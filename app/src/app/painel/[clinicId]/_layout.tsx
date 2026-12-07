import { router, Slot, useLocalSearchParams, usePathname } from 'expo-router';
import { Image } from 'expo-image';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Button, Loading, Muted, Notice, Screen, Text, Title } from '@/components/ui';
import { MaxPanelWidth, Radius, Space, usePalette } from '@/constants/theme';
import { ClinicContext, type ClinicRow } from '@/features/panel/clinic-context';
import { BillingBanner } from '@/features/platform/BillingBanner';
import { cap, vocab } from '@/features/records/vocab';
import { useAuth } from '@/lib/auth';
import { supabase } from '@/lib/supabase';
import { ThemeToggle } from '@/components/ThemeToggle';

// ============================================================================
// MOLDURA DO PAINEL DE UMA CLÍNICA — /painel/<id>/...
// ----------------------------------------------------------------------------
// Carrega a clínica UMA vez e a compartilha com todas as telas internas (agenda,
// serviços, equipe, dashboard…) através do ClinicContext. Assim cada tela só
// faz `const { clinic } = useClinic()` em vez de buscar a clínica de novo.
// <Slot /> (lá embaixo) é o lugar onde a tela atual é desenhada.
// ============================================================================
export default function ClinicPanelLayout() {
  const { clinicId } = useLocalSearchParams<{ clinicId: string }>();
  const { isPlatformAdmin, memberships, signOut } = useAuth();
  const [attempt, setAttempt] = useState(0);
  const key = `${clinicId}|${attempt}`;
  const [response, setResponse] = useState<{ key: string; clinic?: ClinicRow | null; modules?: string[]; error?: string }>();

  useEffect(() => {
    let active = true;
    // Busca a clínica pelo id da URL. Se o usuário não for membro, o RLS faz o banco
    // devolver "nada" (data = null) — e mostramos "Clínica não encontrada".
    // Junto, os módulos que valem para a clínica — os do PLANO + os AVULSOS, já
    // conferindo dependências (o banco calcula em clinic_module_keys) — para
    // mostrar ou esconder menus como "Pacientes".
    Promise.all([
      supabase.from('clinics').select('*').eq('id', clinicId).maybeSingle(),
      supabase.rpc('clinic_module_keys', { p_clinic_id: clinicId }),
    ]).then(([clinicRes, modulesRes]) => {
      if (!active) return;
      const error = clinicRes.error ?? modulesRes.error;
      setResponse(
        error
          ? { key, error: error.message }
          : {
              key,
              clinic: clinicRes.data as ClinicRow | null,
              modules: (modulesRes.data as string[] | null) ?? [],
            },
      );
    });
    return () => {
      active = false;
    };
  }, [clinicId, key]);

  // Mantém a tela atual durante recargas (ex.: depois de salvar configurações).
  const current = response?.key === key ? response : response?.clinic?.id === clinicId ? response : undefined;
  const role = memberships.find((m) => m.clinic_id === clinicId)?.role ?? null;
  // Permissão de interface: esconde botões de gerente para quem não é gerente.
  // (De novo: a proteção real é o RLS/triggers no banco; isto é só para não confundir.)
  const canManage = isPlatformAdmin || role === 'admin';

  const loadedClinic = current?.clinic ?? null;
  const modules = current?.modules;
  const value = useMemo(
    () =>
      loadedClinic
        ? { clinic: loadedClinic, reload: () => setAttempt((n) => n + 1), role, canManage, modules: modules ?? [] }
        : null,
    [loadedClinic, role, canManage, modules],
  );

  if (!current) {
    return (
      <Screen>
        <Loading label="Carregando clínica…" />
      </Screen>
    );
  }
  if (current.error || !value) {
    return (
      <Screen>
        <Title>Clínica não encontrada</Title>
        {current.error ? <Notice tone="danger">{current.error}</Notice> : null}
        <Muted>Você não tem acesso a esta clínica ou ela foi removida.</Muted>
        <Button label="Voltar" onPress={() => router.replace('/painel')} />
        <Button label="Sair" variant="secondary" onPress={signOut} />
      </Screen>
    );
  }

  return (
    <ClinicContext.Provider value={value}>
      <PanelHeader clinic={value.clinic} canManage={canManage} modules={value.modules} isPlatformAdmin={isPlatformAdmin} onSignOut={signOut} />
      <BillingBanner clinic={value.clinic} canManage={canManage} />
      <Slot />
    </ClinicContext.Provider>
  );
}

function PanelHeader({
  clinic,
  canManage,
  modules,
  isPlatformAdmin,
  onSignOut,
}: {
  clinic: ClinicRow;
  canManage: boolean;
  modules: string[];
  isPlatformAdmin: boolean;
  onSignOut: () => void;
}) {
  const c = usePalette();
  const pathname = usePathname();
  const { width } = useWindowDimensions();
  const base = `/painel/${clinic.id}`;
  const tabs = [
    { href: base, label: 'Agenda' },
    { href: `${base}/dashboard`, label: 'Dashboard' },
    { href: `${base}/agendamentos`, label: 'Pedidos recebidos' },
    { href: `${base}/espera`, label: 'Lista de espera' },
    ...(modules.includes('pacientes') ? [{ href: `${base}/pacientes`, label: cap(vocab(clinic.record_vocabulary).people) }] : []),
    ...(canManage
      ? [
          // Módulo Pacientes (adicional): só aparece se a clínica contratou.
          ...(modules.includes('pacientes') ? [{ href: `${base}/fichas`, label: 'Modelos de ficha' }] : []),
          { href: `${base}/servicos`, label: 'Serviços' },
          { href: `${base}/profissionais`, label: 'Profissionais e horários' },
          { href: `${base}/configuracoes`, label: 'Clínica e aparência' },
          { href: `${base}/equipe`, label: 'Equipe e acessos' },
        ]
      : []),
  ];

  return (
    <SafeAreaView edges={['top']} style={{ backgroundColor: c.surface, borderBottomColor: c.border, borderBottomWidth: StyleSheet.hairlineWidth }}>
      <View style={styles.inner}>
        <View style={styles.topRow}>
          {clinic.logo_url ? <Image source={{ uri: clinic.logo_url }} style={styles.logo} contentFit="contain" /> : null}
          <Text numberOfLines={1} style={[styles.name, { color: c.text }]}>
            {clinic.name}
          </Text>
          {isPlatformAdmin ? (
            <Pressable accessibilityRole="link" onPress={() => router.replace(`/painel/admin/clinica/${clinic.id}`)} hitSlop={8}>
              <Text style={[styles.link, { color: c.primary }]}>Gerenciar (admin)</Text>
            </Pressable>
          ) : null}
          <ThemeToggle />
          <Pressable accessibilityRole="link" onPress={() => router.push('/painel/ajuda')} hitSlop={8}>
            <Text style={[styles.link, { color: c.textMuted }]}>Ajuda</Text>
          </Pressable>
          <Pressable accessibilityRole="link" onPress={() => router.push('/painel/conta')} hitSlop={8}>
            <Text style={[styles.link, { color: c.textMuted }]}>Minha conta</Text>
          </Pressable>
          <Pressable accessibilityRole="button" onPress={onSignOut} hitSlop={8}>
            <Text style={[styles.link, { color: c.textMuted }]}>Sair</Text>
          </Pressable>
        </View>
        {/* Menu de abas. No computador/tablet as abas QUEBRAM LINHA quando não cabem —
            antes ficavam escondidas à direita (com 10 abas, "Clínica e aparência" sumia
            e a gerente não conseguia abrir). No celular a linha rola para o lado. */}
        <TabsRow wide={width >= 700}>
          {tabs.map((t) => {
            // Também fica marcada nas telas "dentro" da aba (ex.: /pacientes/<id>).
            const active = pathname === t.href || (t.href !== base && pathname.startsWith(`${t.href}/`));
            return (
              <Pressable
                key={t.href}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                onPress={() => router.replace(t.href as never)}
                style={[styles.tab, { backgroundColor: active ? c.primarySoft : 'transparent' }]}>
                <Text style={[styles.tabText, { color: active ? c.primary : c.textMuted }]}>{t.label}</Text>
              </Pressable>
            );
          })}
        </TabsRow>
      </View>
    </SafeAreaView>
  );
}

function TabsRow({ wide, children }: { wide: boolean; children: React.ReactNode }) {
  if (wide) return <View style={[styles.tabs, styles.tabsWrap]}>{children}</View>;
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator contentContainerStyle={styles.tabs}>
      {children}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  inner: {
    width: '100%',
    maxWidth: MaxPanelWidth,
    alignSelf: 'center',
    paddingHorizontal: Space.lg,
    paddingTop: Space.sm,
    gap: Space.xs,
  },
  topRow: { flexDirection: 'row', alignItems: 'center', gap: Space.md, minHeight: 40 },
  logo: { width: 32, height: 32, borderRadius: 8 },
  name: { flex: 1, fontSize: 17, fontWeight: '700' },
  link: { fontSize: 14, fontWeight: '600' },
  tabs: { gap: Space.xs, paddingBottom: Space.sm },
  tabsWrap: { flexDirection: 'row', flexWrap: 'wrap' },
  tab: { paddingHorizontal: Space.md, paddingVertical: Space.sm, borderRadius: Radius.md },
  tabText: { fontSize: 15, fontWeight: '600' },
});
