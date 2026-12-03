-- ============================================================================
-- AGENDA DA EQUIPE — horários livres e dias com vaga (calendário do "Novo agendamento")
-- ----------------------------------------------------------------------------
-- COMO FUNCIONA
-- - O link público já tinha public_available_slots, mas ele só vale para serviços
--   visíveis no link e respeita a antecedência mínima do paciente. A equipe precisa
--   de outra regra: qualquer serviço ativo, qualquer profissional ativo, a partir de
--   AGORA (sem antecedência mínima) e sem limite de dias à frente.
-- - Um horário é LIVRE quando _staff_slot_check (migration 20261124020000_agenda)
--   não acha nada: nem conflito (outro agendamento, sala ocupada), nem aviso (fora do
--   expediente, pausa, bloqueio). É a MESMA conferência feita ao salvar — então o que
--   aparece como livre salva sem pedir "encaixar mesmo assim".
-- - Remarcando (p_exclude_id): o próprio agendamento não conta como ocupado.
-- - staff_available_days conta as vagas de cada dia de um período (até 42 dias,
--   o tamanho de um calendário mensal) para o calendário marcar os dias com vaga.
-- ============================================================================

create or replace function staff_available_slots(
  p_clinic_id       uuid,
  p_procedure_id    uuid,
  p_modality        appointment_modality,
  p_date            date,
  p_professional_id uuid default null,
  p_duration_min    int default null,
  p_exclude_id      uuid default null
)
returns table (starts_at timestamptz, professional_id uuid, professional_name text)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
declare
  c          clinics;
  pr         procedures;
  prof       professionals;
  w          working_hours;
  t          interval;
  v_start    timestamptz;
  v_duration int;
  v_assigned boolean;
  chk        record;
begin
  if not is_clinic_member(p_clinic_id) then raise exception 'FORBIDDEN'; end if;
  select * into c from clinics where id = p_clinic_id;
  select * into pr from procedures where id = p_procedure_id and clinic_id = p_clinic_id;
  if not found then raise exception 'PROCEDURE_NOT_FOUND'; end if;
  if (p_modality = 'clinica' and not pr.allows_clinic)
     or (p_modality = 'residencial' and not pr.allows_home_care) then
    return;
  end if;

  v_duration := coalesce(p_duration_min, pr.duration_min);
  if v_duration not between 5 and 720 then raise exception 'INVALID_DURATION'; end if;
  -- Serviço sem ninguém marcado em "Quem realiza": qualquer profissional ativo pode.
  v_assigned := exists (select 1 from professional_procedures pp where pp.procedure_id = pr.id);

  for prof in
    select p.* from professionals p
    where p.clinic_id = p_clinic_id and p.active
      and (p_professional_id is null or p.id = p_professional_id)
      and (p_modality = 'clinica' or p.home_care_enabled)
      and (not v_assigned or exists (
            select 1 from professional_procedures pp where pp.procedure_id = pr.id and pp.professional_id = p.id))
    order by p.name
  loop
    for w in
      select * from working_hours wh
      where wh.professional_id = prof.id and wh.weekday = extract(dow from p_date)::int
      order by wh.start_time
    loop
      t := w.start_time::interval;
      while t + make_interval(mins => v_duration) <= w.end_time::interval loop
        v_start := (p_date + t) at time zone c.timezone;
        if v_start >= now() then
          select * into chk from _staff_slot_check(
            c.id, c.timezone, prof.id, prof.travel_buffer_min, pr.id,
            v_duration, pr.requires_room, p_modality, v_start, p_exclude_id, null);
          if chk.o_hard is null and chk.o_soft is null then
            starts_at := v_start;
            professional_id := prof.id;
            professional_name := prof.name;
            return next;
          end if;
        end if;
        t := t + make_interval(mins => c.slot_interval_min);
      end loop;
    end loop;
  end loop;
end $$;

-- Quantos horários livres há em cada dia do período (para marcar o calendário).
create or replace function staff_available_days(
  p_clinic_id       uuid,
  p_procedure_id    uuid,
  p_modality        appointment_modality,
  p_from            date,
  p_to              date,
  p_professional_id uuid default null,
  p_duration_min    int default null,
  p_exclude_id      uuid default null
)
returns table (day date, free int)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
declare
  d date;
  v_today date;
begin
  if not is_clinic_member(p_clinic_id) then raise exception 'FORBIDDEN'; end if;
  if p_to < p_from or p_to - p_from > 42 then raise exception 'INVALID_RANGE'; end if;
  select (now() at time zone timezone)::date into v_today from clinics where id = p_clinic_id;
  d := greatest(p_from, v_today);   -- dias que já passaram não têm vaga
  while d <= p_to loop
    day := d;
    select count(distinct s.starts_at)::int into free
    from staff_available_slots(p_clinic_id, p_procedure_id, p_modality, d, p_professional_id, p_duration_min, p_exclude_id) s;
    return next;
    d := d + 1;
  end loop;
end $$;

revoke all on function staff_available_slots(uuid, uuid, appointment_modality, date, uuid, int, uuid) from public, anon;
revoke all on function staff_available_days(uuid, uuid, appointment_modality, date, date, uuid, int, uuid) from public, anon;
grant execute on function staff_available_slots(uuid, uuid, appointment_modality, date, uuid, int, uuid) to authenticated;
grant execute on function staff_available_days(uuid, uuid, appointment_modality, date, date, uuid, int, uuid) to authenticated;
