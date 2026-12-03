// ============================================================================
// CAMPOS DE DATA E HORA SEM DIGITAR
// ----------------------------------------------------------------------------
// DateField: um botão com a data por extenso; tocando, abre o calendário do mês
//   logo abaixo (CalendarPicker). Escolheu o dia, fecha.
// TimeField: um botão com o horário; tocando, abre os horários de 30 em 30 min
//   para tocar. Para um minuto "quebrado" (ex.: 12:45), há o campo "Outro".
// Os dois aceitam `optional`: aparece "Limpar" e o valor pode ficar vazio.
// Usados nos bloqueios de agenda (EventForm) e na lista de espera.
// ============================================================================
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { CalendarPicker, monthOf } from '@/components/CalendarPicker';
import { Field, Text } from '@/components/ui';
import { Radius, Space, usePalette } from '@/constants/theme';
import { formatDateLong, isValidTime, maskTime, todayInTimeZone } from '@/lib/format';
import { minutesToHHMM } from '@/lib/tz';

export function DateField({
  label,
  value,
  onChange,
  timeZone,
  optional,
  placeholder = 'Escolher data',
}: {
  label: string;
  /** YYYY-MM-DD ou null (vazio). */
  value: string | null;
  onChange: (date: string | null) => void;
  timeZone: string;
  optional?: boolean;
  placeholder?: string;
}) {
  const today = todayInTimeZone(timeZone);
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState(monthOf(value ?? today));
  const text = value ? formatDateLong(value).replace(/^./, (ch) => ch.toUpperCase()) : placeholder;
  return (
    <View style={styles.field}>
      <FieldButton
        label={label}
        text={text}
        empty={!value}
        open={open}
        onPress={() => {
          if (!open) setMonth(monthOf(value ?? today));
          setOpen(!open);
        }}
        onClear={optional && value ? () => onChange(null) : undefined}
      />
      {open ? (
        <CalendarPicker
          month={month}
          onMonthChange={setMonth}
          value={value}
          today={today}
          onChange={(d) => {
            onChange(d);
            setOpen(false);
          }}
        />
      ) : null}
    </View>
  );
}

const DEFAULT_TIMES = Array.from({ length: (22 - 6) * 2 + 1 }, (_, i) => minutesToHHMM(6 * 60 + i * 30));

export function TimeField({
  label,
  value,
  onChange,
  optional,
  placeholder = 'Escolher',
}: {
  label: string;
  /** HH:MM ou '' (vazio). */
  value: string;
  onChange: (time: string) => void;
  optional?: boolean;
  placeholder?: string;
}) {
  const c = usePalette();
  const [open, setOpen] = useState(false);
  const [other, setOther] = useState('');
  return (
    <View style={styles.field}>
      <FieldButton
        label={label}
        text={value || placeholder}
        empty={!value}
        open={open}
        onPress={() => setOpen(!open)}
        onClear={optional && value ? () => onChange('') : undefined}
      />
      {open ? (
        <View style={[styles.panel, { borderColor: c.border, backgroundColor: c.surface }]}>
          <View style={styles.times}>
            {DEFAULT_TIMES.map((t) => {
              const selected = t === value;
              return (
                <Pressable
                  key={t}
                  accessibilityRole="radio"
                  accessibilityState={{ selected }}
                  onPress={() => {
                    onChange(t);
                    setOpen(false);
                  }}
                  style={[
                    styles.time,
                    { backgroundColor: selected ? c.primary : c.background, borderColor: selected ? c.primary : c.border },
                  ]}>
                  <Text style={{ color: selected ? c.primaryText : c.text, fontWeight: '600', fontVariant: ['tabular-nums'] }}>{t}</Text>
                </Pressable>
              );
            })}
          </View>
          <Field
            label="Outro horário"
            value={other}
            onChangeText={(t) => {
              const masked = maskTime(t);
              setOther(masked);
              if (isValidTime(masked)) {
                onChange(masked);
                setOpen(false);
                setOther('');
              }
            }}
            keyboardType="number-pad"
            placeholder="12:45"
          />
        </View>
      ) : null}
    </View>
  );
}

function FieldButton({
  label,
  text,
  empty,
  open,
  onPress,
  onClear,
}: {
  label: string;
  text: string;
  empty: boolean;
  open: boolean;
  onPress: () => void;
  onClear?: () => void;
}) {
  const c = usePalette();
  return (
    <View style={{ gap: Space.xs }}>
      <View style={styles.labelRow}>
        <Text style={styles.label}>{label}</Text>
        {onClear ? (
          <Pressable accessibilityRole="button" accessibilityLabel={`Limpar ${label}`} onPress={onClear} hitSlop={8}>
            <Text style={{ color: c.primary, fontWeight: '600', fontSize: 14 }}>Limpar</Text>
          </Pressable>
        ) : null}
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${text}`}
        accessibilityState={{ expanded: open }}
        onPress={onPress}
        style={[styles.button, { borderColor: open ? c.primary : c.border, backgroundColor: c.surface }]}>
        <Text style={{ flex: 1, fontSize: 16, color: empty ? c.textMuted : c.text }} numberOfLines={1}>
          {text}
        </Text>
        <Text style={{ color: c.textMuted }}>{open ? '▲' : '▼'}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  field: { gap: Space.sm, flexGrow: 1, flexBasis: 0, minWidth: 140 },
  labelRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  label: { fontSize: 15, fontWeight: '600' },
  button: {
    minHeight: 50,
    borderWidth: 1,
    borderRadius: Radius.md,
    paddingHorizontal: Space.md,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Space.sm,
  },
  panel: { borderWidth: 1, borderRadius: Radius.lg, padding: Space.sm, gap: Space.sm },
  times: { flexDirection: 'row', flexWrap: 'wrap', gap: Space.xs },
  time: { minWidth: 64, minHeight: 40, borderWidth: 1, borderRadius: Radius.sm, alignItems: 'center', justifyContent: 'center' },
});
