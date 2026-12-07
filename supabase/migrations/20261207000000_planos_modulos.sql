-- ============================================================================
-- PLANOS COM MÓDULOS + MÓDULO ANAMNESE SEPARADO
-- ----------------------------------------------------------------------------
-- COMO FUNCIONA
-- 1) Cada plano diz quais módulos já inclui (tabela plan_modules).
--    Ex.: "Agendamento + Pacientes" inclui o módulo 'pacientes'.
-- 2) Continua valendo o módulo AVULSO (clinic_modules): o gerente do sistema
--    liga um módulo extra numa clínica, com preço combinado.
-- 3) clinic_has_module(clínica, módulo) = o plano inclui OU está ligado avulso,
--    o módulo está ativo E, se ele depende de outro (modules.requires), a
--    clínica também tem o outro. Ex.: 'anamnese' depende de 'pacientes'.
-- 4) A anamnese virou módulo próprio: modelos de ficha de anamnese, ficha de
--    avaliação no prontuário e o link da anamnese para o paciente.
--    O módulo 'pacientes' fica com: lista, prontuário, evolução e fotos.
-- 5) Cobrança: o valor do módulo avulso só soma se o plano NÃO o inclui.
--
-- RECEITA para um módulo novo: insert em modules (com requires se depender de
-- outro) e marcar nos planos pela tela Planos. Nada mais muda aqui.
-- ============================================================================

-- 1. Dependência entre módulos
alter table modules add column if not exists requires text references modules (key) on delete set null;

update modules
   set name = 'Pacientes e prontuário',
       description = 'Lista de pacientes, prontuário, evolução dos atendimentos, fotos, preparação e cuidados.'
 where key = 'pacientes';

insert into modules (key, name, description, price_monthly, sort_order, requires)
values ('anamnese', 'Anamnese e fichas de avaliação',
        'Modelos de anamnese, ficha de avaliação no prontuário e link para o paciente preencher antes. Precisa do módulo Pacientes.',
        0, 2, 'pacientes')
on conflict (key) do nothing;

-- Quem já tinha Pacientes continua com tudo o que usava (a anamnese vinha junto).
insert into clinic_modules (clinic_id, module_key, price_monthly)
select clinic_id, 'anamnese', 0 from clinic_modules where module_key = 'pacientes'
on conflict do nothing;

-- 2. Módulos incluídos em cada plano
create table if not exists plan_modules (
  plan_id    uuid not null references plans (id) on delete cascade,
  module_key text not null references modules (key) on delete cascade,
  primary key (plan_id, module_key)
);
alter table plan_modules enable row level security;
drop policy if exists plan_modules_select on plan_modules;
create policy plan_modules_select on plan_modules for select to authenticated using (true);
drop policy if exists plan_modules_admin on plan_modules;
create policy plan_modules_admin on plan_modules for all to authenticated
  using (is_platform_admin()) with check (is_platform_admin());

-- 3. A clínica tem o módulo? (plano OU avulso; ativo; dependência atendida)
create or replace function clinic_has_module(p_clinic_id uuid, p_key text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare
  m modules;
begin
  select * into m from modules where key = p_key and active;
  if not found then return false; end if;
  if not (
       exists (select 1 from clinic_modules cm where cm.clinic_id = p_clinic_id and cm.module_key = p_key)
    or exists (select 1 from clinics c join plan_modules pm on pm.plan_id = c.plan_id
               where c.id = p_clinic_id and pm.module_key = p_key)
  ) then
    return false;
  end if;
  -- Dependência (ex.: anamnese precisa de pacientes). Evita laço infinito.
  if m.requires is not null and m.requires <> p_key then
    return clinic_has_module(p_clinic_id, m.requires);
  end if;
  return true;
end $$;
revoke all on function clinic_has_module(uuid, text) from public, anon;
grant execute on function clinic_has_module(uuid, text) to authenticated;

-- Lista dos módulos que valem para a clínica (o app usa para mostrar abas e botões).
create or replace function clinic_module_keys(p_clinic_id uuid) returns text[]
language plpgsql stable security definer set search_path = public as $$
begin
  if not (is_clinic_member(p_clinic_id) or is_platform_admin()) then raise exception 'FORBIDDEN'; end if;
  return coalesce((select array_agg(m.key order by m.sort_order, m.key) from modules m
                   where clinic_has_module(p_clinic_id, m.key)), '{}');
end $$;
revoke all on function clinic_module_keys(uuid) from public, anon;
grant execute on function clinic_module_keys(uuid) to authenticated;

-- 4. Anamnese protegida pelo módulo 'anamnese'
-- Modelos: todos veem os da clínica (Pacientes); criar/editar modelo de anamnese exige Anamnese.
drop policy if exists record_templates_write on record_templates;
create policy record_templates_write on record_templates for all to authenticated
  using (can_manage_clinic(clinic_id) and clinic_has_module(clinic_id, 'pacientes')
         and (kind <> 'anamnese' or clinic_has_module(clinic_id, 'anamnese')))
  with check (can_manage_clinic(clinic_id) and clinic_has_module(clinic_id, 'pacientes')
              and (kind <> 'anamnese' or clinic_has_module(clinic_id, 'anamnese')));

-- Registro novo de anamnese no prontuário exige o módulo (os antigos continuam legíveis).
create or replace function record_entries_anamnese_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.kind = 'anamnese' and not clinic_has_module(new.clinic_id, 'anamnese') then
    raise exception 'MODULE_DISABLED';
  end if;
  return new;
end $$;
drop trigger if exists record_entries_anamnese_guard on record_entries;
create trigger record_entries_anamnese_guard before insert on record_entries
  for each row execute function record_entries_anamnese_guard();

-- Link da anamnese: as mesmas funções de antes, agora conferindo 'anamnese'.
CREATE OR REPLACE FUNCTION public.create_intake_link(p_contact_id uuid, p_template_id uuid, p_days integer DEFAULT 7)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare
  ct contacts;
  v_token text := encode(extensions.gen_random_bytes(24), 'hex');
  v_expires timestamptz := now() + make_interval(days => least(greatest(coalesce(p_days, 7), 1), 30));
begin
  select * into ct from contacts where id = p_contact_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  if not exists (select 1 from clinic_members where clinic_id = ct.clinic_id and user_id = auth.uid()) then
    raise exception 'FORBIDDEN';
  end if;
  if not clinic_has_module(ct.clinic_id, 'anamnese') then raise exception 'MODULE_DISABLED'; end if;
  if not exists (select 1 from record_templates where id = p_template_id and clinic_id = ct.clinic_id
                 and kind = 'anamnese' and active) then
    raise exception 'TEMPLATE_NOT_FOUND';
  end if;
  insert into record_intake_links (clinic_id, contact_id, template_id, token_hash, expires_at, created_by)
  values (ct.clinic_id, p_contact_id, p_template_id, _intake_hash(v_token), v_expires, auth.uid());
  perform _log_record(ct.clinic_id, p_contact_id, 'link', null);
  return json_build_object('token', v_token, 'expires_at', v_expires);
end $function$;
CREATE OR REPLACE FUNCTION public.public_intake(p_token text)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare
  l record_intake_links;
begin
  select * into l from record_intake_links where token_hash = _intake_hash(p_token);
  if not found then raise exception 'INTAKE_NOT_FOUND'; end if;
  if l.used_at is not null then raise exception 'INTAKE_USED'; end if;
  if l.expires_at < now() then raise exception 'INTAKE_EXPIRED'; end if;
  if not clinic_has_module(l.clinic_id, 'anamnese') then raise exception 'INTAKE_NOT_FOUND'; end if;
  return (
    select json_build_object(
      'clinic', json_build_object('name', c.name, 'logo_url', c.logo_url, 'primary_color', c.primary_color,
                                  'secondary_color', c.secondary_color, 'font_family', c.font_family,
                                  'vocabulary', c.record_vocabulary),
      'first_name', split_part(ct.full_name, ' ', 1),
      'title', t.name,
      'description', t.description,
      'fields', t.fields,
      'expires_at', l.expires_at)
    from clinics c, contacts ct, record_templates t
    where c.id = l.clinic_id and ct.id = l.contact_id and t.id = l.template_id
  );
end $function$;
CREATE OR REPLACE FUNCTION public.public_intake_submit(p_token text, p_answers jsonb, p_consent boolean)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare
  l record_intake_links;
  t record_templates;
  ct contacts;
  v_answers jsonb;
  v_entry uuid;
begin
  if not coalesce(p_consent, false) then raise exception 'CONSENT_REQUIRED'; end if;
  select * into l from record_intake_links where token_hash = _intake_hash(p_token) for update;
  if not found then raise exception 'INTAKE_NOT_FOUND'; end if;
  if l.used_at is not null then raise exception 'INTAKE_USED'; end if;
  if l.expires_at < now() then raise exception 'INTAKE_EXPIRED'; end if;
  if not clinic_has_module(l.clinic_id, 'anamnese') then raise exception 'INTAKE_NOT_FOUND'; end if;

  select * into t from record_templates where id = l.template_id;
  select * into ct from contacts where id = l.contact_id;
  v_answers := _clean_answers(t.fields, p_answers, true);

  insert into record_entries (clinic_id, contact_id, kind, template_id, title, fields, answers,
                              source, status, signed_at, signed_name)
  values (l.clinic_id, l.contact_id, 'anamnese', t.id, t.name, t.fields, v_answers,
          'link', 'assinado', now(), ct.full_name || ' (pelo link)')
  returning id into v_entry;

  update record_intake_links set used_at = now(), entry_id = v_entry where id = l.id;
  update contacts set health_consent_at = coalesce(health_consent_at, now()) where id = l.contact_id;
  insert into record_access_log (clinic_id, contact_id, user_name, action, entry_id)
  values (l.clinic_id, l.contact_id, ct.full_name || ' (paciente)', 'criar', v_entry);
  return json_build_object('ok', true);
end $function$;
CREATE OR REPLACE FUNCTION public.intake_links_status(p_contact_id uuid)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  ct contacts;
begin
  select * into ct from contacts where id = p_contact_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  if not exists (select 1 from clinic_members where clinic_id = ct.clinic_id and user_id = auth.uid()) then
    raise exception 'FORBIDDEN';
  end if;
  if not clinic_has_module(ct.clinic_id, 'anamnese') then raise exception 'MODULE_DISABLED'; end if;
  return coalesce((
    select json_agg(x order by x.created_at desc) from (
      select l.created_at, l.expires_at, l.used_at, t.name as template_name
      from record_intake_links l
      left join record_templates t on t.id = l.template_id
      where l.contact_id = p_contact_id
      order by l.created_at desc
      limit 5
    ) x
  ), '[]'::json);
end $function$;

-- 5. Painel do gerente do sistema: módulos do plano não somam de novo no preço.
CREATE OR REPLACE FUNCTION public.platform_overview()
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'storage', 'auth'
AS $function$
declare
  v_result json;
  v_grace  int;
begin
  if not is_platform_admin() then raise exception 'FORBIDDEN'; end if;
  select grace_days into v_grace from platform_settings where id = 1;

  with
  per as (
    select
      c.id, c.name, c.slug, c.status, c.created_at, c.public_booking_enabled,
      c.plan_id, p.name as plan_name, coalesce(c.monthly_price, p.price_monthly) as price,
      p.max_professionals, c.due_day, c.next_due_date, c.trial_ends_on, c.suspended_reason,
      c.google_notify_enabled,
      -- Módulos adicionais contratados (preço combinado ou de tabela).
      coalesce((select json_agg(json_build_object('key', m.key, 'name', m.name,
                                                  'price', coalesce(cm.price_monthly, m.price_monthly))
                                order by m.sort_order, m.name)
                from clinic_modules cm join modules m on m.key = cm.module_key
                where cm.clinic_id = c.id and m.active
          and not exists (select 1 from plan_modules pm where pm.plan_id = c.plan_id and pm.module_key = cm.module_key)), '[]'::json) as modules,
      (select coalesce(sum(coalesce(cm.price_monthly, m.price_monthly)), 0)
         from clinic_modules cm join modules m on m.key = cm.module_key
        where cm.clinic_id = c.id and m.active
          and not exists (select 1 from plan_modules pm where pm.plan_id = c.plan_id and pm.module_key = cm.module_key)) as modules_price,
      -- Módulos que já vêm no plano (não somam no preço).
      coalesce((select json_agg(json_build_object('key', m.key, 'name', m.name) order by m.sort_order, m.name)
                from plan_modules pm join modules m on m.key = pm.module_key
                where pm.plan_id = c.plan_id and m.active), '[]'::json) as plan_modules,
      (select count(*) from appointments a where a.clinic_id = c.id) as appts_total,
      (select count(*) from appointments a where a.clinic_id = c.id and a.created_at >= now() - interval '30 days') as appts_30d,
      (select count(*) from appointments a where a.clinic_id = c.id and a.channel = 'portal'
                                             and a.created_at >= now() - interval '30 days') as portal_30d,
      (select count(*) from appointments a where a.clinic_id = c.id and a.starts_at >= now()
                                             and a.status <> 'cancelado') as upcoming,
      (select count(*) from contacts ct where ct.clinic_id = c.id) as contacts,
      (select count(*) from professionals pf where pf.clinic_id = c.id and pf.active) as professionals,
      (select count(*) from clinic_members m where m.clinic_id = c.id) as members,
      (select count(*) from procedures s where s.clinic_id = c.id and s.active and s.public_visible
          and exists (select 1 from professional_procedures pp join professionals pf on pf.id = pp.professional_id
                      where pp.procedure_id = s.id and pf.active and pf.public_visible)) as public_services,
      (select count(*) from professionals pf where pf.clinic_id = c.id and pf.active and pf.public_visible
          and exists (select 1 from working_hours w where w.professional_id = pf.id)) as pros_with_hours,
      (select coalesce(sum(views), 0) from portal_daily_stats s where s.clinic_id = c.id
                                                               and s.day >= current_date - 30) as views_30d,
      (select coalesce(sum((o.metadata->>'size')::bigint), 0) from storage.objects o
          where o.bucket_id in ('clinic-assets', 'clinic-records') and o.name like c.id::text || '/%') as storage_bytes,
      (select count(*) from appointments a where a.clinic_id = c.id and a.google_sync_error is not null
                                             and a.updated_at >= now() - interval '30 days') as google_errors_30d,
      (select max(u.last_sign_in_at) from clinic_members m join auth.users u on u.id = m.user_id
          where m.clinic_id = c.id) as last_sign_in,
      greatest(
        (select max(a.updated_at) from appointments a where a.clinic_id = c.id),
        (select max(ct.updated_at) from contacts ct where ct.clinic_id = c.id)) as last_activity,
      (select max(pay.paid_on) from clinic_payments pay where pay.clinic_id = c.id) as last_payment
    from clinics c
    left join plans p on p.id = c.plan_id
  ),
  enriched as (
    select per.*,
      coalesce(per.price, 0) + per.modules_price as total_price,
      case when per.next_due_date is not null and per.next_due_date < current_date
           then current_date - per.next_due_date else 0 end as days_overdue,
      array_remove(array[
        case when per.status in ('suspensa', 'cancelada') then 'Clínica ' || per.status end,
        case when per.status not in ('suspensa', 'cancelada') and not per.public_booking_enabled
             then 'Link desligado pela clínica' end,
        case when per.public_services = 0 then 'Nenhum serviço disponível no link' end,
        case when per.pros_with_hours = 0 then 'Nenhum profissional com horário' end,
        case when per.google_errors_30d > 0 then 'Erros na sincronização com o Google' end,
        case when per.max_professionals is not null and per.professionals > per.max_professionals
             then 'Acima do limite de profissionais do plano' end,
        case when per.status = 'ativa' and per.next_due_date is not null and per.next_due_date < current_date
             then 'Pagamento em atraso' end,
        case when per.status = 'ativa' and per.next_due_date is null
             and coalesce(per.price, 0) + per.modules_price > 0
             then 'Sem data de vencimento' end
      ], null) as problems
    from per
  )
  select json_build_object(
    'generated_at', now(),
    'grace_days', coalesce(v_grace, 7),
    'totals', json_build_object(
      'clinics', (select count(*) from clinics),
      'by_status', coalesce((select json_object_agg(status, n) from (select status, count(*) n from clinics group by 1) s), '{}'::json),
      'mrr', coalesce((select sum(total_price) from enriched where status = 'ativa'), 0),
      'received_month', coalesce((select sum(amount) from clinic_payments
                                  where date_trunc('month', paid_on) = date_trunc('month', current_date)), 0),
      'overdue', (select count(*) from enriched where status = 'ativa' and days_overdue > 0),
      'with_problems', (select count(*) from enriched where cardinality(problems) > 0),
      'appts_30d', (select coalesce(sum(appts_30d), 0) from enriched),
      'portal_30d', (select coalesce(sum(portal_30d), 0) from enriched),
      'views_30d', (select coalesce(sum(views_30d), 0) from enriched),
      'users', (select count(*) from auth.users),
      'db_bytes', pg_database_size(current_database()),
      'storage_bytes', (select coalesce(sum((metadata->>'size')::bigint), 0) from storage.objects)
    ),
    'clinics', coalesce((select json_agg(e order by e.name) from enriched e), '[]'::json)
  ) into v_result;
  return v_result;
end $function$;

-- 6. Os três planos combinados (preço a definir na tela Planos).
insert into plans (name, description, price_monthly, sort_order)
select v.name, v.description, 0, v.sort_order
from (values
  ('Agendamento', 'Agenda, link de agendamento online, lista de espera e painel.', 1),
  ('Agendamento + Pacientes', 'Tudo do Agendamento + pacientes, prontuário, evolução e fotos.', 2),
  ('Agendamento + Pacientes + Anamnese', 'Tudo do anterior + anamnese, fichas de avaliação e link da anamnese.', 3)
) as v(name, description, sort_order)
where not exists (select 1 from plans p where p.name = v.name);

insert into plan_modules (plan_id, module_key)
select p.id, k.key
from plans p
join (values
  ('Agendamento + Pacientes', 'pacientes'),
  ('Agendamento + Pacientes + Anamnese', 'pacientes'),
  ('Agendamento + Pacientes + Anamnese', 'anamnese')
) as k(plan, key) on k.plan = p.name
on conflict do nothing;
