// ============================================================================
// CALENDÁRIO MENSAL — escolher uma data tocando no dia (sem digitar)
// ----------------------------------------------------------------------------
// Reutilizável: recebe a data escolhida (YYYY-MM-DD) e avisa quando outra é tocada.
// Opcional: `marks` diz quantas vagas há em cada dia (o dia ganha "3 livres";
// dia sem vaga fica apagado, mas ainda pode ser tocado — a equipe pode encaixar).
// A semana começa no domingo, como no calendário brasileiro de parede.
// ============================================================================
import { Pressable, StyleSheet, View } from 'react-native';

import { Text } from '@/components/ui';
import { Radius, Space, usePalette } from '@/constants/theme';
import { addDays } from '@/lib/format';

const WEEK = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];

/** Primeiro dia do mês (YYYY-MM-01) de uma data. */
export const monthOf = (date: string) => `${date.slice(0, 7)}-01`;

/** Os 42 dias (6 semanas) que aparecem na grade do mês, começando no domingo. */
export function monthGrid(month: string): string[] {
  const [y, m] = month.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1, 1, 12));
  const start = addDays(month, -first.getUTCDay());
  return Array.from({ length: 42 }, (_, i) => addDays(start, i));
}

export function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1, 12));
  return d.toISOString().slice(0, 8) + '01';
}

export function CalendarPicker({
  month,
  onMonthChange,
  value,
  onChange,
  today,
  marks,
}: {
  /** Mês mostrado (YYYY-MM-01). */
  month: string;
  onMonthChange: (month: string) => void;
  value: string | null;
  onChange: (date: string) => void;
  /** Hoje, no fuso da clínica. */
  today: string;
  /** Vagas por dia; undefined = não mostrar; null = carregando. */
  marks?: Record<string, number> | null;
}) {
  const c = usePalette();
  const days = monthGrid(month);
  const title = new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(`${month}T12:00:00Z`),
  );

  return (
    <View style={[styles.box, { borderColor: c.border, backgroundColor: c.surface }]}>
      <View style={styles.header}>
        <NavButton label="‹" name="Mês anterior" onPress={() => onMonthChange(shiftMonth(month, -1))} />
        <Text style={styles.title}>{title.replace(/^./, (ch) => ch.toUpperCase())}</Text>
        <NavButton label="›" name="Próximo mês" onPress={() => onMonthChange(shiftMonth(month, 1))} />
      </View>
      <View style={styles.row}>
        {WEEK.map((w) => (
          <Text key={w} style={[styles.week, { color: c.textMuted }]}>
            {w}
          </Text>
        ))}
      </View>
      <View style={styles.grid}>
        {days.map((d) => {
          const inMonth = d.slice(0, 7) === month.slice(0, 7);
          const past = d < today;
          const selected = d === value;
          const free = marks ? marks[d] : undefined;
          const empty = marks && !past && inMonth && !free;
          return (
            <Pressable
              key={d}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              accessibilityLabel={`${Number(d.slice(8))}${free ? `, ${free} horários livres` : ''}`}
              onPress={() => onChange(d)}
              style={[
                styles.cell,
                selected && { backgroundColor: c.primary },
                !selected && d === today && { borderColor: c.primary, borderWidth: 1.5 },
              ]}>
              <Text
                style={[
                  styles.num,
                  {
                    color: selected ? c.primaryText : !inMonth || past || empty ? c.textMuted : c.text,
                    opacity: !inMonth ? 0.35 : past || empty ? 0.55 : 1,
                  },
                ]}>
                {Number(d.slice(8))}
              </Text>
              {free && inMonth && !past ? (
                <Text style={[styles.free, { color: selected ? c.primaryText : c.success }]}>{free} livres</Text>
              ) : marks === null && inMonth && !past ? (
                <Text style={[styles.free, { color: c.textMuted }]}>…</Text>
              ) : (
                <Text style={styles.free}> </Text>
              )}
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

function NavButton({ label, name, onPress }: { label: string; name: string; onPress: () => void }) {
  const c = usePalette();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={name}
      onPress={onPress}
      hitSlop={8}
      style={[styles.nav, { borderColor: c.border }]}>
      <Text style={{ fontSize: 20, fontWeight: '700', color: c.text }}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  box: { borderWidth: 1, borderRadius: Radius.lg, padding: Space.sm, gap: Space.xs },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: Space.xs },
  title: { fontSize: 16, fontWeight: '700' },
  nav: { width: 40, height: 36, borderWidth: 1, borderRadius: Radius.sm, alignItems: 'center', justifyContent: 'center' },
  row: { flexDirection: 'row' },
  week: { width: `${100 / 7}%`, textAlign: 'center', fontSize: 12, fontWeight: '600', paddingVertical: 2 },
  grid: { flexDirection: 'row', flexWrap: 'wrap' },
  cell: {
    width: `${100 / 7}%`,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: Radius.sm,
    borderWidth: 1.5,
    borderColor: 'transparent',
  },
  num: { fontSize: 16, fontWeight: '600' },
  free: { fontSize: 10, fontWeight: '600' },
});
