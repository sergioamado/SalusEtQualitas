// ============================================================================
// ESCOLHER DIA E HORÁRIO (equipe) — calendário + horários livres do serviço
// ----------------------------------------------------------------------------
// COMO FUNCIONA
// 1) O calendário do mês mostra, em cada dia, quantos horários livres existem
//    para o serviço escolhido (fetchFreeDays → banco staff_available_days).
// 2) Tocando num dia, aparecem os horários livres daquele dia, separados em
//    Manhã / Tarde / Noite (fetchFreeSlots → staff_available_slots).
// 3) Sem profissional escolhido, cada horário mostra quem está livre; tocar
//    escolhe o horário E o profissional.
// O cálculo considera expediente, pausas, bloqueios, outros agendamentos,
// salas e o deslocamento do atendimento residencial — tudo no banco.
// ============================================================================
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { CalendarPicker, monthGrid, monthOf } from '@/components/CalendarPicker';
import { Button, Loading, Muted, Notice, SectionLabel, Text } from '@/components/ui';
import { Radius, Space, usePalette } from '@/constants/theme';
import { formatDateLong, formatTime, todayInTimeZone } from '@/lib/format';

import { fetchFreeDays, fetchFreeSlots, type FreeSlot, type Modality } from './api';

type Props = {
  clinicId: string;
  timeZone: string;
  procedureId: string;
  modality: Modality;
  professionalId: string | null;
  durationMin: number;
  excludeId: string | null;
  date: string;
  onDateChange: (date: string) => void;
  /** Horário escolhido (HH:MM) e profissional, para destacar o chip. */
  time: string;
  onPick: (slot: FreeSlot) => void;
};

export function SlotPicker(props: Props) {
  const { clinicId, timeZone, procedureId, modality, professionalId, durationMin, excludeId, date } = props;
  const c = usePalette();
  const today = todayInTimeZone(timeZone);
  const [month, setMonth] = useState(monthOf(date));
  const [reload, setReload] = useState(0);
  const base = [clinicId, procedureId, modality, professionalId, durationMin, excludeId, reload].join('|');

  // Vagas por dia do mês mostrado
  const daysKey = `${base}|${month}`;
  const [days, setDays] = useState<{ key: string; marks?: Record<string, number> }>();
  useEffect(() => {
    let active = true;
    const grid = monthGrid(month);
    fetchFreeDays({ clinicId, procedureId, modality, professionalId, durationMin, excludeId, from: grid[0], to: grid[41] })
      .then((marks) => active && setDays({ key: daysKey, marks }))
      .catch(() => active && setDays({ key: daysKey, marks: {} }));
    return () => {
      active = false;
    };
  }, [clinicId, procedureId, modality, professionalId, durationMin, excludeId, month, daysKey]);

  // Horários do dia escolhido
  const slotsKey = `${base}|${date}`;
  const [slots, setSlots] = useState<{ key: string; list?: FreeSlot[]; error?: string }>();
  useEffect(() => {
    let active = true;
    fetchFreeSlots({ clinicId, procedureId, modality, professionalId, durationMin, excludeId, date })
      .then((list) => active && setSlots({ key: slotsKey, list }))
      .catch((e: Error) => active && setSlots({ key: slotsKey, error: e.message }));
    return () => {
      active = false;
    };
  }, [clinicId, procedureId, modality, professionalId, durationMin, excludeId, date, slotsKey]);

  const marks = days?.key === daysKey ? days.marks : null;
  const current = slots?.key === slotsKey ? slots : null;

  // Sem profissional escolhido: um chip por horário + profissional. Com: um por horário.
  const groups: { label: string; items: FreeSlot[] }[] = [
    { label: 'Manhã', items: [] },
    { label: 'Tarde', items: [] },
    { label: 'Noite', items: [] },
  ];
  for (const s of current?.list ?? []) {
    const hour = Number(formatTime(s.starts_at, timeZone).slice(0, 2));
    groups[hour < 12 ? 0 : hour < 18 ? 1 : 2].items.push(s);
  }

  return (
    <View style={{ gap: Space.sm }}>
      <CalendarPicker
        month={month}
        onMonthChange={setMonth}
        value={date}
        onChange={(d) => {
          props.onDateChange(d);
          if (d.slice(0, 7) !== month.slice(0, 7)) setMonth(monthOf(d));
        }}
        today={today}
        marks={marks}
      />
      <Text style={{ fontWeight: '700' }}>{formatDateLong(date).replace(/^./, (ch) => ch.toUpperCase())}</Text>

      {current?.error ? (
        <>
          <Notice tone="danger">{current.error}</Notice>
          <Button label="Tentar novamente" variant="secondary" onPress={() => setReload((r) => r + 1)} />
        </>
      ) : !current ? (
        <Loading label="Buscando horários livres…" />
      ) : current.list!.length === 0 ? (
        <Notice tone="warning">
          {date < today
            ? 'Este dia já passou. Para registrar um atendimento antigo, use “Outro horário”.'
            : 'Nenhum horário livre neste dia. Escolha outro dia no calendário ou use “Outro horário” para encaixar.'}
        </Notice>
      ) : (
        groups
          .filter((g) => g.items.length)
          .map((g) => (
            <View key={g.label} style={{ gap: Space.xs }}>
              <SectionLabel>
                {g.label} ({g.items.length})
              </SectionLabel>
              <View style={styles.grid}>
                {g.items.map((s) => {
                  const hhmm = formatTime(s.starts_at, timeZone);
                  const selected = hhmm === props.time && (!professionalId || professionalId === s.professional_id);
                  return (
                    <Pressable
                      key={`${s.starts_at}|${s.professional_id}`}
                      accessibilityRole="radio"
                      accessibilityState={{ selected }}
                      onPress={() => props.onPick(s)}
                      style={[
                        styles.slot,
                        {
                          backgroundColor: selected ? c.primary : c.surface,
                          borderColor: selected ? c.primary : c.border,
                        },
                      ]}>
                      <Text style={[styles.slotTime, { color: selected ? c.primaryText : c.text }]}>{hhmm}</Text>
                      {professionalId ? null : (
                        <Text numberOfLines={1} style={[styles.slotWho, { color: selected ? c.primaryText : c.textMuted }]}>
                          {s.professional_name.split(' ')[0]}
                        </Text>
                      )}
                    </Pressable>
                  );
                })}
              </View>
            </View>
          ))
      )}
      {professionalId ? null : current?.list?.length ? (
        <Muted style={{ fontSize: 13 }}>Sem profissional escolhido: cada horário mostra quem está livre.</Muted>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: Space.sm },
  slot: {
    minWidth: 76,
    minHeight: 44,
    paddingHorizontal: Space.md,
    paddingVertical: 4,
    borderRadius: Radius.md,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  slotTime: { fontSize: 16, fontWeight: '700', fontVariant: ['tabular-nums'] },
  slotWho: { fontSize: 11, fontWeight: '600', maxWidth: 90 },
});
