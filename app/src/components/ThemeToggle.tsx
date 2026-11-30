// Botão pequeno de "modo noturno" (usado nos cabeçalhos).
// Um toque alterna entre claro e escuro. Para voltar ao "Automático"
// (seguir o aparelho), use a tela Minha conta.
import { Pressable, StyleSheet } from 'react-native';

import { Text } from '@/components/ui';
import { usePalette } from '@/constants/theme';
import { useThemeMode } from '@/lib/theme-mode';

export function ThemeToggle({ color }: { color?: string }) {
  const c = usePalette();
  const { scheme, setMode } = useThemeMode();
  const dark = scheme === 'dark';
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={dark ? 'Usar modo claro' : 'Usar modo noturno'}
      onPress={() => setMode(dark ? 'light' : 'dark')}
      hitSlop={8}>
      <Text style={[styles.text, { color: color ?? c.textMuted }]}>{dark ? '☀ Claro' : '☾ Noturno'}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  text: { fontSize: 14, fontWeight: '600' },
});
