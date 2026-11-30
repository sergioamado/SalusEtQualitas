// ============================================================================
// MODO NOTURNO — a pessoa escolhe: Automático, Claro ou Escuro
// ----------------------------------------------------------------------------
// COMO FUNCIONA
// - As cores dos dois modos ficam em constants/theme.ts (light e dark). Todas as
//   telas pegam as cores com usePalette(), então trocar o modo aqui troca o app
//   inteiro de uma vez — nenhuma tela precisa saber disso.
// - A escolha fica guardada NO APARELHO (AsyncStorage; no site, o localStorage do
//   navegador). Não vai para o banco: cada pessoa/aparelho tem a sua.
// - "Automático" segue o que está configurado no celular/computador.
// ============================================================================
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Appearance, Platform, useColorScheme } from 'react-native';

import { SchemeContext, type Scheme } from '@/constants/theme';

export type ThemeMode = 'auto' | 'light' | 'dark';
const KEY = 'salus.theme-mode';

type ModeValue = { mode: ThemeMode; scheme: Scheme; setMode: (m: ThemeMode) => void };
const ModeContext = createContext<ModeValue>({ mode: 'auto', scheme: 'light', setMode: () => {} });

/** Para os botões de escolha (ThemeToggle e a tela "Minha conta"). */
export const useThemeMode = () => useContext(ModeContext);

export function ThemeModeProvider({ children }: { children: ReactNode }) {
  const [mode, setModeState] = useState<ThemeMode>('auto');
  const system = useColorScheme();

  // Lê a escolha guardada (uma vez, ao abrir o app).
  useEffect(() => {
    AsyncStorage.getItem(KEY)
      .then((v) => {
        if (v === 'light' || v === 'dark') {
          setModeState(v);
          if (Platform.OS !== 'web') Appearance.setColorScheme(v);
        }
      })
      .catch(() => {});
  }, []);

  const scheme: Scheme = mode === 'auto' ? (system === 'dark' ? 'dark' : 'light') : mode;

  // No site: avisa o navegador (barras de rolagem, campos de data e o fundo da
  // página acompanham o tema, sem "piscar" branco ao rolar).
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    document.documentElement.style.colorScheme = scheme;
    document.body.style.backgroundColor = scheme === 'dark' ? '#0D1413' : '#F6F8F8';
  }, [scheme]);

  const value = useMemo<ModeValue>(
    () => ({
      mode,
      scheme,
      setMode: (m) => {
        setModeState(m);
        AsyncStorage.setItem(KEY, m).catch(() => {});
        // No celular: também ajusta teclado, alertas e componentes do sistema.
        if (Platform.OS !== 'web') Appearance.setColorScheme(m === 'auto' ? 'unspecified' : m);
      },
    }),
    [mode, scheme],
  );

  return (
    <ModeContext.Provider value={value}>
      {/* null = automático: usePalette() segue o aparelho. */}
      <SchemeContext.Provider value={mode === 'auto' ? null : mode}>{children}</SchemeContext.Provider>
    </ModeContext.Provider>
  );
}
