-- ============================================================================
-- MÓDULO PACIENTES — ACOMPANHAMENTO FOTOGRÁFICO
-- ----------------------------------------------------------------------------
-- COMO FUNCIONA
-- - O arquivo da foto vai para o bucket PRIVADO clinic-records/<clínica>/<paciente>/
--   (criado na migration 20261127000000_modulo_pacientes; sem link público).
-- - Cada foto ganha uma linha em record_photos (etiqueta, observação, atendimento).
--   A tabela não tem políticas RLS: só as funções abaixo leem e gravam, conferindo
--   quem pode (as mesmas regras do prontuário) e anotando o acesso.
-- - Foto do corpo é dado sensível (LGPD): antes da primeira foto, a equipe registra
--   que o paciente AUTORIZOU o registro fotográfico (photo_consent_at).
-- - APAGAR (decisão do dono do produto, 2026-12-03): quem tirou pode apagar no
--   MESMO DIA (foto tremida); depois disso, só o dono da clínica. Fica registrado
--   quem apagou. A linha some da tela (deleted_at) e o arquivo é removido do Storage
--   pelo app, liberado por uma política que só vale para foto já marcada como apagada.
-- - ETIQUETAS ("Rosto – frente", "Joelho direito"...): cada clínica pode editar a
--   sua lista (clinics.photo_labels). Vazia = o app usa a lista pronta da área.
-- ============================================================================

-- ---------------------------------------------------------------------
-- 1. Autorização de imagem e etiquetas
-- ---------------------------------------------------------------------
alter table contacts
  add column if not exists photo_consent_at timestamptz,
  add column if not exists photo_consent_by text;

alter table clinics
  add column if not exists photo_labels text[]
    check (photo_labels is null or cardinality(photo_labels) <= 80);

-- ---------------------------------------------------------------------
-- 2. Fotos
-- ---------------------------------------------------------------------
create table if not exists record_photos (
  id             uuid primary key default gen_random_uuid(),
  clinic_id      uuid not null references clinics (id) on delete cascade,
  contact_id     uuid not null,
  appointment_id uuid references appointments (id) on delete set null,
  storage_path   text not null unique,
  -- Miniatura (~400 px) para a galeria abrir rápido; a foto grande só ao tocar.
  thumb_path     text unique,
  label          text check (char_length(label) <= 60),
  note           text check (char_length(note) <= 500),
  created_by     uuid references auth.users (id) on delete set null,
  author_name    text,
  created_at     timestamptz not null default now(),
  deleted_at     timestamptz,
  deleted_by     uuid references auth.users (id) on delete set null,
  deleted_name   text,
  -- Igual aos registros: paciente com fotos não é apagado por engano.
  foreign key (contact_id, clinic_id) references contacts (id, clinic_id)
);
alter table record_photos add column if not exists thumb_path text unique;
create index if not exists record_photos_contact_idx on record_photos (contact_id, created_at desc);
alter table record_photos enable row level security;

-- Novas ações no registro de acesso.
alter table record_access_log drop constraint if exists record_access_log_action_check;
alter table record_access_log add constraint record_access_log_action_check check (action in (
  'ver', 'criar', 'editar', 'assinar', 'adendo', 'excluir_rascunho', 'link',
  'ver_fotos', 'foto', 'excluir_foto', 'autorizar_fotos'));

-- Pode apagar esta foto? Dono: sempre. Quem tirou: só no mesmo dia (fuso da clínica).
create or replace function _can_delete_photo(ph record_photos) returns boolean
language sql stable security definer set search_path = public as $$
  select _is_clinic_owner(ph.clinic_id) or (
    ph.created_by = auth.uid()
    and (ph.created_at at time zone cl.timezone)::date = (now() at time zone cl.timezone)::date)
  from clinics cl where cl.id = ph.clinic_id;
$$;

-- ---------------------------------------------------------------------
-- 3. Funções usadas pelo painel
-- ---------------------------------------------------------------------

-- Lista as fotos do paciente (e o que a tela precisa para mostrar os botões).
create or replace function record_photos_list(p_contact_id uuid) returns json
language plpgsql volatile security definer set search_path = public as $$
declare
  ct contacts;
  v_owner boolean;
begin
  select * into ct from contacts where id = p_contact_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  v_owner := _is_clinic_owner(ct.clinic_id);
  if not (clinic_has_module(ct.clinic_id, 'pacientes') or v_owner) then raise exception 'MODULE_DISABLED'; end if;
  if not _can_view_records(ct.clinic_id, p_contact_id) then raise exception 'FORBIDDEN'; end if;

  perform _log_record(ct.clinic_id, p_contact_id, 'ver_fotos', null);

  return json_build_object(
    'consent_at', ct.photo_consent_at,
    'consent_by', ct.photo_consent_by,
    'labels', (select photo_labels from clinics where id = ct.clinic_id),
    'is_owner', v_owner,
    'can_write', clinic_has_module(ct.clinic_id, 'pacientes')
                 and (v_owner or _my_professional_id(ct.clinic_id) is not null),
    'photos', coalesce((
      select json_agg(json_build_object(
        'id', ph.id, 'path', ph.storage_path, 'thumb_path', ph.thumb_path, 'label', ph.label, 'note', ph.note,
        'appointment_id', ph.appointment_id, 'author_name', ph.author_name,
        'created_at', ph.created_at, 'can_delete', _can_delete_photo(ph)
      ) order by ph.created_at desc)
      from record_photos ph
      where ph.contact_id = p_contact_id and ph.deleted_at is null
    ), '[]'::json)
  );
end $$;

-- Registra uma foto que o app acabou de enviar para o Storage.
drop function if exists add_record_photo(uuid, text, text, text, uuid);
create or replace function add_record_photo(
  p_contact_id     uuid,
  p_path           text,
  p_label          text default null,
  p_note           text default null,
  p_appointment_id uuid default null,
  p_thumb_path     text default null
) returns uuid
language plpgsql volatile security definer set search_path = public as $$
declare
  ct contacts;
  v_id uuid;
begin
  select * into ct from contacts where id = p_contact_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  if not clinic_has_module(ct.clinic_id, 'pacientes') then raise exception 'MODULE_DISABLED'; end if;
  if not (_is_clinic_owner(ct.clinic_id) or _my_professional_id(ct.clinic_id) is not null) then
    raise exception 'FORBIDDEN';
  end if;
  if not _can_view_records(ct.clinic_id, p_contact_id) then raise exception 'FORBIDDEN'; end if;
  if ct.photo_consent_at is null then raise exception 'PHOTO_CONSENT_REQUIRED'; end if;
  -- O arquivo precisa estar na pasta deste paciente e já ter sido enviado.
  if p_path is null or p_path not like ct.clinic_id || '/' || ct.id || '/foto-%'
     or not exists (select 1 from storage.objects o where o.bucket_id = 'clinic-records' and o.name = p_path) then
    raise exception 'INVALID_PHOTO';
  end if;
  if p_thumb_path is not null and (p_thumb_path not like ct.clinic_id || '/' || ct.id || '/foto-%'
     or not exists (select 1 from storage.objects o where o.bucket_id = 'clinic-records' and o.name = p_thumb_path)) then
    raise exception 'INVALID_PHOTO';
  end if;
  if p_appointment_id is not null and not exists (
       select 1 from appointments a where a.id = p_appointment_id and a.contact_id = p_contact_id) then
    raise exception 'INVALID_APPOINTMENT';
  end if;

  insert into record_photos (clinic_id, contact_id, appointment_id, storage_path, thumb_path, label, note, created_by, author_name)
  values (ct.clinic_id, ct.id, p_appointment_id, p_path, p_thumb_path,
          nullif(left(btrim(coalesce(p_label, '')), 60), ''),
          nullif(left(btrim(coalesce(p_note, '')), 500), ''),
          auth.uid(), _actor_name(ct.clinic_id))
  returning id into v_id;
  perform _log_record(ct.clinic_id, ct.id, 'foto', null);
  return v_id;
end $$;

-- Apaga uma foto (marca como apagada). Devolve os caminhos dos arquivos (foto e
-- miniatura) para o app removê-los do Storage.
drop function if exists delete_record_photo(uuid);
create or replace function delete_record_photo(p_id uuid) returns text[]
language plpgsql volatile security definer set search_path = public as $$
declare
  ph record_photos;
begin
  select * into ph from record_photos where id = p_id and deleted_at is null;
  if not found then raise exception 'NOT_FOUND'; end if;
  if not _can_delete_photo(ph) then raise exception 'PHOTO_DELETE_FORBIDDEN'; end if;
  update record_photos
     set deleted_at = now(), deleted_by = auth.uid(), deleted_name = _actor_name(ph.clinic_id)
   where id = p_id;
  perform _log_record(ph.clinic_id, ph.contact_id, 'excluir_foto', null);
  return array_remove(array[ph.storage_path, ph.thumb_path], null);
end $$;

-- Registra que o paciente autorizou o registro fotográfico.
create or replace function set_photo_consent(p_contact_id uuid) returns void
language plpgsql volatile security definer set search_path = public as $$
declare
  ct contacts;
begin
  select * into ct from contacts where id = p_contact_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  if not _can_view_records(ct.clinic_id, p_contact_id) then raise exception 'FORBIDDEN'; end if;
  if ct.photo_consent_at is not null then return; end if;
  update contacts set photo_consent_at = now(), photo_consent_by = _actor_name(ct.clinic_id) where id = p_contact_id;
  perform _log_record(ct.clinic_id, p_contact_id, 'autorizar_fotos', null);
end $$;

-- Lista de etiquetas da clínica (só o dono). Lista vazia = volta à lista pronta.
create or replace function set_photo_labels(p_clinic_id uuid, p_labels text[]) returns void
language plpgsql volatile security definer set search_path = public as $$
declare
  v_clean text[];
begin
  if not _is_clinic_owner(p_clinic_id) then raise exception 'FORBIDDEN'; end if;
  select array_agg(l order by ord) into v_clean from (
    select distinct on (lower(l)) l, ord
    from (select left(btrim(x), 60) as l, ord from unnest(p_labels) with ordinality as u(x, ord)) s
    where l <> ''
    order by lower(l), ord
  ) d;
  if cardinality(v_clean) > 80 then raise exception 'TOO_MANY_LABELS'; end if;
  update clinics set photo_labels = v_clean where id = p_clinic_id;
end $$;

-- ---------------------------------------------------------------------
-- 4. Storage: apagar o arquivo de uma foto JÁ marcada como apagada
--   (por quem a apagou). Os demais arquivos do prontuário continuam sem exclusão.
-- ---------------------------------------------------------------------
create or replace function _storage_can_delete_photo(p_name text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from record_photos
                 where (storage_path = p_name or thumb_path = p_name)
                   and deleted_at is not null and deleted_by = auth.uid());
$$;

drop policy if exists clinic_records_delete on storage.objects;
create policy clinic_records_delete on storage.objects for delete to authenticated
  using (bucket_id = 'clinic-records' and public._storage_can_delete_photo(name));

-- ---------------------------------------------------------------------
-- 5. Exclusão definitiva da clínica: inclui as fotos
-- ---------------------------------------------------------------------
create or replace function admin_purge_clinic(p_clinic_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  delete from record_photos where clinic_id = p_clinic_id;
  delete from record_intake_links where clinic_id = p_clinic_id;
  delete from record_addenda where clinic_id = p_clinic_id;
  delete from record_entries where clinic_id = p_clinic_id;
  delete from record_access_log where clinic_id = p_clinic_id;
  delete from appointments where clinic_id = p_clinic_id;
  delete from waitlist where clinic_id = p_clinic_id;
  delete from schedule_events where clinic_id = p_clinic_id;
  delete from clinics where id = p_clinic_id;
end $$;

-- ---------------------------------------------------------------------
-- 6. Permissões
-- ---------------------------------------------------------------------
revoke all on function _can_delete_photo(record_photos) from public, anon, authenticated;
revoke all on function _storage_can_delete_photo(text) from public, anon;
grant execute on function _storage_can_delete_photo(text) to authenticated;

revoke all on function record_photos_list(uuid) from public, anon;
revoke all on function add_record_photo(uuid, text, text, text, uuid, text) from public, anon;
revoke all on function delete_record_photo(uuid) from public, anon;
revoke all on function set_photo_consent(uuid) from public, anon;
revoke all on function set_photo_labels(uuid, text[]) from public, anon;
grant execute on function record_photos_list(uuid) to authenticated;
grant execute on function add_record_photo(uuid, text, text, text, uuid, text) to authenticated;
grant execute on function delete_record_photo(uuid) to authenticated;
grant execute on function set_photo_consent(uuid) to authenticated;
grant execute on function set_photo_labels(uuid, text[]) to authenticated;

revoke all on function admin_purge_clinic(uuid) from public, anon, authenticated;
grant execute on function admin_purge_clinic(uuid) to service_role;
