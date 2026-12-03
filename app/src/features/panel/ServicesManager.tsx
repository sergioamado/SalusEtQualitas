// ============================================================================
// SERVIÇOS DA CLÍNICA — cadastrar, clonar, editar, desativar e excluir
// ----------------------------------------------------------------------------
// COMO FUNCIONA
// - A tela tem dois modos: a LISTA (ServicesList) e o FORMULÁRIO (ServiceForm).
//   Cada modo desenha a própria <Screen>, com uma barra FIXA no topo (header) que
//   não some ao rolar — assim busca, filtros e "+ Novo" estão sempre à mão, mesmo
//   com muitos serviços. No formulário, "Salvar" fica fixo embaixo (footer).
// - Lista: busca por nome, filtros (No link, Só interno, Desativados, Com aviso),
//   dois jeitos de ver (Lista compacta ou Cartões com foto) e "Selecionar" para
//   fazer a mesma ação em vários serviços de uma vez.
// - CLONAR: abre o formulário já preenchido com tudo do serviço original (fotos,
//   profissionais, salas, orientações). Nada é gravado até tocar em "Criar cópia";
//   a cópia entra na lista logo abaixo do original.
// - FOTOS COMPARTILHADAS: original e cópia usam o mesmo arquivo de foto. Por isso,
//   antes de apagar uma foto do Storage, releaseImages() confere no banco se algum
//   outro serviço ainda usa aquele endereço.
// - Excluir só funciona para serviço sem agendamentos (o banco bloqueia com o
//   código 23503). Para esses, a tela oferece DESATIVAR, que guarda o histórico.
// ============================================================================
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useState, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, TextInput, useWindowDimensions, View } from 'react-native';

import { ServiceMedia } from '@/components/ServiceMedia';
import { Sheet } from '@/components/Sheet';
import {
  Badge,
  Button,
  Card,
  Checkbox,
  Chip,
  Field,
  Loading,
  Muted,
  Notice,
  Screen,
  SectionLabel,
  Text,
  Title,
  ToggleRow,
} from '@/components/ui';
import { Radius, Space, useBrandFonts, usePalette } from '@/constants/theme';
import { formatDuration, formatPrice } from '@/lib/format';
import { supabase } from '@/lib/supabase';
import { pickAndUploadImage, removeUploadedImage } from '@/lib/upload';
import { youTubeId, youTubeWatchUrl } from '@/lib/youtube';

type Service = {
  id: string;
  name: string;
  description: string | null;
  duration_min: number;
  price: number | null;
  allows_clinic: boolean;
  allows_home_care: boolean;
  requires_room: boolean;
  public_visible: boolean;
  active: boolean;
  image_url: string | null;
  video_url: string | null;
  sort_order: number;
  /** Orientações ao paciente (módulo Pacientes ou não — servem para qualquer negócio). */
  prep_instructions: string | null;
  care_instructions: string | null;
  /** Modelo de anamnese sugerido ao enviar a ficha por link (módulo Pacientes). */
  anamnese_template_id: string | null;
};
type Named = { id: string; name: string; active: boolean };
type Data = {
  services: Service[];
  professionals: Named[];
  rooms: Named[];
  /** procedure_id -> ids */
  profBy: Record<string, string[]>;
  roomBy: Record<string, string[]>;
  /** Modelos de anamnese ativos (vazio se o módulo Pacientes estiver desligado). */
  anamneses: { id: string; name: string }[];
};
type Message = { tone: 'success' | 'danger' | 'warning'; text: string };

const DURATIONS = [15, 30, 45, 60, 90, 120];
const VIEW_KEY = 'salus.services-view';

async function loadData(clinicId: string): Promise<Data> {
  const [s, p, r, t] = await Promise.all([
    supabase.from('procedures').select('*').eq('clinic_id', clinicId).order('sort_order').order('name'),
    supabase.from('professionals').select('id,name,active').eq('clinic_id', clinicId).order('name'),
    supabase.from('rooms').select('id,name,active').eq('clinic_id', clinicId).order('name'),
    // Sem o módulo, a segurança do banco simplesmente devolve lista vazia.
    supabase.from('record_templates').select('id,name').eq('clinic_id', clinicId).eq('kind', 'anamnese').eq('active', true).order('name'),
  ]);
  const error = s.error ?? p.error ?? r.error ?? t.error;
  if (error) throw new Error(error.message);
  const services = (s.data ?? []) as Service[];
  const ids = services.map((x) => x.id);
  const profBy: Record<string, string[]> = {};
  const roomBy: Record<string, string[]> = {};
  if (ids.length) {
    const [pp, pr] = await Promise.all([
      supabase.from('professional_procedures').select('procedure_id,professional_id').in('procedure_id', ids),
      supabase.from('procedure_rooms').select('procedure_id,room_id').in('procedure_id', ids),
    ]);
    if (pp.error ?? pr.error) throw new Error((pp.error ?? pr.error)!.message);
    for (const row of pp.data ?? []) (profBy[row.procedure_id] ??= []).push(row.professional_id);
    for (const row of pr.data ?? []) (roomBy[row.procedure_id] ??= []).push(row.room_id);
  }
  return {
    services,
    professionals: (p.data ?? []) as Named[],
    rooms: (r.data ?? []) as Named[],
    profBy,
    roomBy,
    anamneses: (t.data ?? []) as { id: string; name: string }[],
  };
}

/**
 * Apaga do Storage as fotos que NENHUM serviço usa mais.
 * (Original e cópia compartilham a mesma foto: só apaga quando ninguém mais aponta para ela.)
 */
async function releaseImages(urls: (string | null | undefined)[]) {
  const list = [...new Set(urls.filter((u): u is string => !!u))];
  if (!list.length) return;
  const { data, error } = await supabase.from('procedures').select('image_url').in('image_url', list);
  if (error) return; // na dúvida, não apaga nada
  const used = new Set((data ?? []).map((r) => r.image_url as string));
  await Promise.all(list.filter((u) => !used.has(u)).map((u) => removeUploadedImage(u)));
}

/** Busca sem diferenciar maiúsculas nem acentos ("massagem" acha "Massagem Relaxante"). */
const plain = (t: string) =>
  t
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();

/** O que impede o serviço de aparecer no link (null = tudo certo). */
function problemOf(s: Service, data: Data): string | null {
  if (!s.active) return null;
  const profs = (data.profBy[s.id] ?? []).filter((id) => data.professionals.some((p) => p.id === id && p.active));
  if (profs.length === 0) return 'Sem profissional: não aparece no link.';
  if (s.allows_clinic && s.requires_room && !data.rooms.some((r) => r.active))
    return 'Precisa de sala, mas a clínica não tem salas ativas.';
  return null;
}

function modalityLabel(s: Service) {
  if (s.allows_clinic && s.allows_home_care) return 'Clínica e residencial';
  return s.allows_home_care ? 'Residencial' : 'Na clínica';
}

/** Cadastro dos serviços da clínica: o que aparece no link de agendamento, foto e vídeo. */
export function ServicesManager({ clinicId }: { clinicId: string }) {
  const [version, setVersion] = useState(0);
  const key = `${clinicId}|${version}`;
  const [response, setResponse] = useState<{ key: string; data?: Data; error?: string }>();
  // Formulário aberto: editar (service), clonar (source) ou novo (os dois nulos).
  const [form, setForm] = useState<{ service: Service | null; source: Service | null } | null>(null);
  const [message, setMessage] = useState<Message | null>(null);

  useEffect(() => {
    let active = true;
    loadData(clinicId)
      .then((data) => active && setResponse({ key, data }))
      .catch((e: Error) => active && setResponse({ key, error: e.message }));
    return () => {
      active = false;
    };
  }, [clinicId, key]);

  // Mantém a lista na tela enquanto recarrega.
  const current = response?.key === key ? response : response?.data ? response : undefined;
  const refresh = () => setVersion((v) => v + 1);

  if (!current || current.error || !current.data) {
    return (
      <Screen wide safeTop={false}>
        <Title>Serviços</Title>
        {current ? (
          <Notice tone="danger">{current.error ?? 'Erro ao carregar.'}</Notice>
        ) : (
          <Loading label="Carregando serviços…" />
        )}
      </Screen>
    );
  }
  const data = current.data;

  if (form) {
    return (
      <ServiceForm
        // key: trocar de serviço recria o formulário do zero
        key={form.service?.id ?? `novo-${form.source?.id ?? ''}`}
        clinicId={clinicId}
        service={form.service}
        source={form.source}
        data={data}
        onClose={(text) => {
          setForm(null);
          if (text) setMessage({ tone: 'success', text });
          refresh();
        }}
      />
    );
  }

  return (
    <ServicesList
      data={data}
      message={message}
      setMessage={setMessage}
      refresh={refresh}
      onNew={() => {
        setMessage(null);
        setForm({ service: null, source: null });
      }}
      onEdit={(s) => {
        setMessage(null);
        setForm({ service: s, source: null });
      }}
      onClone={(s) => {
        setMessage(null);
        setForm({ service: null, source: s });
      }}
    />
  );
}

// ---------------------------------------------------------------------
// Lista
// ---------------------------------------------------------------------

type Filter = 'all' | 'link' | 'internal' | 'inactive' | 'issues';
type View_ = 'list' | 'cards';

const FILTERS: { key: Filter; label: string; test: (s: Service, d: Data) => boolean }[] = [
  { key: 'all', label: 'Todos', test: () => true },
  { key: 'link', label: 'No link', test: (s) => s.active && s.public_visible },
  { key: 'internal', label: 'Só interno', test: (s) => s.active && !s.public_visible },
  { key: 'inactive', label: 'Desativados', test: (s) => !s.active },
  { key: 'issues', label: 'Com aviso', test: (s, d) => !!problemOf(s, d) },
];

function ServicesList({
  data,
  message,
  setMessage,
  refresh,
  onNew,
  onEdit,
  onClone,
}: {
  data: Data;
  message: Message | null;
  setMessage: (m: Message | null) => void;
  refresh: () => void;
  onNew: () => void;
  onEdit: (s: Service) => void;
  onClone: (s: Service) => void;
}) {
  const c = usePalette();
  const { width } = useWindowDimensions();
  const wide = width >= 760;
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [view, setView] = useState<View_>('list');
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [toDelete, setToDelete] = useState<Service[] | null>(null);
  // Celular: o botão "⋯" abre este menu com todas as ações do serviço.
  const [menu, setMenu] = useState<ItemProps | null>(null);

  // Lembra o jeito de ver escolhido (neste aparelho).
  useEffect(() => {
    AsyncStorage.getItem(VIEW_KEY)
      .then((v) => (v === 'list' || v === 'cards') && setView(v))
      .catch(() => {});
  }, []);
  const changeView = (v: View_) => {
    setView(v);
    AsyncStorage.setItem(VIEW_KEY, v).catch(() => {});
  };

  const all = data.services;
  const test = FILTERS.find((f) => f.key === filter)!.test;
  const q = plain(query.trim());
  const shown = all.filter((s) => test(s, data) && (!q || plain(s.name).includes(q)));
  // Mudar a ordem só faz sentido olhando a lista inteira.
  const canReorder = filter === 'all' && !q && !selecting;
  const onPortal = all.filter((s) => FILTERS[1].test(s, data) && !problemOf(s, data)).length;

  const isSelected = (id: string) => selected.includes(id);
  const toggleSelected = (id: string) =>
    setSelected((l) => (l.includes(id) ? l.filter((x) => x !== id) : [...l, id]));
  const stopSelecting = () => {
    setSelecting(false);
    setSelected([]);
  };

  /** Mesma alteração em um ou vários serviços (ativar, desativar, link). */
  const update = async (ids: string[], patch: Partial<Service>, done: string) => {
    setBusy(true);
    setMessage(null);
    const { error } = await supabase.from('procedures').update(patch).in('id', ids);
    setBusy(false);
    if (error) {
      setMessage({ tone: 'danger', text: 'Não foi possível alterar. Tente novamente.' });
    } else {
      setMessage({ tone: 'success', text: done });
      stopSelecting();
    }
    refresh();
  };

  const move = async (id: string, delta: -1 | 1) => {
    const list = [...all];
    const index = list.findIndex((s) => s.id === id);
    const target = index + delta;
    if (target < 0 || target >= list.length) return;
    [list[index], list[target]] = [list[target], list[index]];
    const results = await Promise.all(
      list.map((s, i) => (s.sort_order === i ? null : supabase.from('procedures').update({ sort_order: i }).eq('id', s.id))),
    );
    if (results.some((r) => r?.error)) setMessage({ tone: 'danger', text: 'Não foi possível mudar a ordem.' });
    refresh();
  };

  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const chosen = all.filter((s) => selected.includes(s.id));

  // ---- Barra fixa do topo ----
  const search = (
    <View style={[styles.search, { backgroundColor: c.surface, borderColor: c.border }]}>
      <Text style={{ color: c.textMuted }}>⌕</Text>
      <SearchInput value={query} onChangeText={setQuery} />
      {query ? <MiniButton label="✕" accessibilityLabel="Limpar busca" onPress={() => setQuery('')} bare /> : null}
    </View>
  );
  const viewSwitch = (
    <View style={[styles.segment, { borderColor: c.border }]}>
      <Segment label="☰ Lista" selected={view === 'list'} onPress={() => changeView('list')} />
      <Segment label="▦ Cartões" selected={view === 'cards'} onPress={() => changeView('cards')} />
    </View>
  );
  const selectPill = (
    <Pill
      label={selecting ? 'Cancelar seleção' : '☑ Selecionar'}
      selected={selecting}
      onPress={() => (selecting ? stopSelecting() : setSelecting(true))}
    />
  );
  const pills = (
    <>
      {FILTERS.map((f) => {
        const n = all.filter((s) => f.test(s, data)).length;
        if (f.key === 'issues' && n === 0 && filter !== 'issues') return null;
        return (
          <Pill
            key={f.key}
            label={`${f.label} ${n}`}
            selected={filter === f.key}
            tone={f.key === 'issues' ? 'warning' : undefined}
            onPress={() => setFilter(f.key)}
          />
        );
      })}
      {wide ? (
        <>
          <View style={[styles.divider, { backgroundColor: c.border }]} />
          {selectPill}
        </>
      ) : null}
    </>
  );
  const header = (
    <>
      {wide ? (
        <View style={styles.headerRow}>
          <Text style={styles.headerTitle}>Serviços</Text>
          <View style={styles.flex}>{search}</View>
          {viewSwitch}
          <MiniButton label="+ Novo serviço" tone="primary" onPress={onNew} />
        </View>
      ) : (
        <View style={styles.headerRow}>
          <View style={styles.flex}>{search}</View>
          <MiniButton label="+ Novo" tone="primary" onPress={onNew} />
        </View>
      )}
      {wide ? (
        <View style={[styles.headerRow, styles.wrap]}>{pills}</View>
      ) : (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.headerRow}>
          {pills}
        </ScrollView>
      )}
      {selecting ? (
        <View style={[styles.headerRow, styles.wrap]}>
          <Text style={{ fontWeight: '700' }}>{plural(selected.length, 'selecionado', 'selecionados')}</Text>
          <MiniButton
            label={shown.every((s) => isSelected(s.id)) && shown.length ? 'Desmarcar todos' : `Marcar os ${shown.length} da lista`}
            bare
            onPress={() =>
              setSelected(shown.every((s) => isSelected(s.id)) ? [] : [...new Set([...selected, ...shown.map((s) => s.id)])])
            }
          />
        </View>
      ) : null}
    </>
  );

  // ---- Barra de ações em massa (fixa embaixo, aparece quando há selecionados) ----
  const footer =
    selecting && selected.length ? (
      <View style={[styles.headerRow, styles.wrap]}>
        <MiniButton label="Pôr no link" disabled={busy} onPress={() => update(selected, { public_visible: true }, 'Serviços colocados no link.')} />
        <MiniButton label="Tirar do link" disabled={busy} onPress={() => update(selected, { public_visible: false }, 'Serviços tirados do link.')} />
        <MiniButton label="Ativar" disabled={busy} onPress={() => update(selected, { active: true }, 'Serviços ativados.')} />
        <MiniButton label="Desativar" disabled={busy} onPress={() => update(selected, { active: false }, 'Serviços desativados.')} />
        <MiniButton label="Excluir" tone="danger" disabled={busy} onPress={() => setToDelete(chosen)} />
      </View>
    ) : undefined;

  return (
    <Screen wide safeTop={false} header={header} footer={footer}>
      {wide ? null : (
        <View style={[styles.headerRow, styles.wrap]}>
          {/* flexGrow (sem encolher): se faltar espaço, os botões descem para a linha de baixo */}
          <View style={{ flexGrow: 1 }}>
            <Title>Serviços</Title>
          </View>
          {viewSwitch}
          {selectPill}
        </View>
      )}
      <Muted>
        {all.length
          ? `${onPortal} de ${plural(all.length, 'serviço aparece', 'serviços aparecem')} hoje no link de agendamento. A ordem da lista é a mesma que o paciente vê.`
          : 'Cadastre os serviços que a clínica oferece. Eles aparecem no link de agendamento.'}
      </Muted>
      {data.professionals.length === 0 ? (
        <Notice tone="warning">
          Esta clínica ainda não tem profissionais. Um serviço só aparece no link quando alguém o realiza. Se você mesmo(a)
          atende, vá em Profissionais e horários e toque em “Sim, eu atendo”.
        </Notice>
      ) : null}
      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
      {!canReorder && all.length > 1 && !selecting ? (
        <Muted style={{ fontSize: 13 }}>Para mudar a ordem, volte para “Todos” e limpe a busca.</Muted>
      ) : null}

      {all.length === 0 ? (
        <Card style={{ alignItems: 'center' }}>
          <Text style={styles.name}>Nenhum serviço cadastrado ainda</Text>
          <Button label="+ Criar o primeiro serviço" onPress={onNew} />
        </Card>
      ) : shown.length === 0 ? (
        <Card style={{ alignItems: 'center' }}>
          <Muted>Nenhum serviço encontrado com essa busca ou filtro.</Muted>
          <MiniButton
            label="Mostrar todos"
            onPress={() => {
              setQuery('');
              setFilter('all');
            }}
          />
        </Card>
      ) : (
        <View style={view === 'cards' ? styles.grid : { gap: Space.sm }}>
          {shown.map((s) => {
            const index = all.indexOf(s);
            const props: ItemProps = {
              s,
              problem: problemOf(s, data),
              selecting,
              selected: isSelected(s.id),
              busy,
              onToggleSelect: () => toggleSelected(s.id),
              onEdit: () => onEdit(s),
              onClone: () => onClone(s),
              onLink: () =>
                update([s.id], { public_visible: !s.public_visible }, s.public_visible ? `“${s.name}” saiu do link.` : `“${s.name}” está no link.`),
              onActive: () => update([s.id], { active: !s.active }, s.active ? `“${s.name}” desativado.` : `“${s.name}” ativado.`),
              onDelete: () => setToDelete([s]),
              onMenu: () => setMenu(props),
              compact: !wide,
              order: canReorder
                ? { up: index > 0 ? () => move(s.id, -1) : null, down: index < all.length - 1 ? () => move(s.id, 1) : null }
                : null,
            };
            return view === 'cards' ? (
              <View key={s.id} style={{ width: width >= 1000 ? '32%' : width >= 600 ? '48.5%' : '100%' }}>
                <ServiceTile {...props} />
              </View>
            ) : (
              <ServiceRow key={s.id} {...props} />
            );
          })}
        </View>
      )}

      {menu ? <ActionsSheet p={menu} onClose={() => setMenu(null)} /> : null}
      {toDelete ? (
        <DeleteSheet
          services={toDelete}
          onClose={(text, tone) => {
            setToDelete(null);
            if (text) {
              setMessage({ tone: tone ?? 'success', text });
              stopSelecting();
              refresh();
            }
          }}
        />
      ) : null}
    </Screen>
  );
}

type ItemProps = {
  s: Service;
  problem: string | null;
  selecting: boolean;
  selected: boolean;
  busy: boolean;
  onToggleSelect: () => void;
  onEdit: () => void;
  onClone: () => void;
  onLink: () => void;
  onActive: () => void;
  onDelete: () => void;
  onMenu: () => void;
  /** Tela estreita (celular): ações ficam no menu "⋯". */
  compact: boolean;
  order: { up: (() => void) | null; down: (() => void) | null } | null;
};

function StatusBadges({ s }: { s: Service }) {
  return (
    <View style={styles.badges}>
      {!s.active ? <Badge label="Desativado" /> : s.public_visible ? <Badge label="No link" tone="success" /> : <Badge label="Só interno" />}
      {s.video_url ? <Badge label="Vídeo" tone="primary" /> : null}
      {s.prep_instructions ? <Badge label="Preparo" tone="primary" /> : null}
      {s.care_instructions ? <Badge label="Cuidados" tone="primary" /> : null}
    </View>
  );
}

function Actions({ p, start }: { p: ItemProps; start?: boolean }) {
  const { s } = p;
  return (
    <View style={[styles.actions, styles.wrap, start && { justifyContent: 'flex-start' }]}>
      {start && p.order && !p.compact ? <OrderButtons order={p.order} horizontal /> : null}
      <MiniButton label="Editar" onPress={p.onEdit} />
      <MiniButton label="⧉ Clonar" onPress={p.onClone} />
      {p.compact ? <MiniButton label="⋯ Mais" accessibilityLabel="Mais ações" onPress={p.onMenu} /> : null}
      {p.compact ? null : s.active ? (
        <MiniButton label={s.public_visible ? 'Tirar do link' : 'Pôr no link'} disabled={p.busy} onPress={p.onLink} />
      ) : null}
      {p.compact ? null : (
        <>
          <MiniButton label={s.active ? 'Desativar' : 'Ativar'} disabled={p.busy} onPress={p.onActive} />
          <MiniButton label="Excluir" tone="danger" onPress={p.onDelete} />
        </>
      )}
    </View>
  );
}

/** Uma linha compacta: cabem muitos serviços na tela. */
function ServiceRow(p: ItemProps) {
  const c = usePalette();
  const { s } = p;
  const body = (
    <>
      {p.selecting ? <CheckMark checked={p.selected} /> : p.order && !p.compact ? <OrderButtons order={p.order} /> : null}
      <View style={[styles.rowThumb, { backgroundColor: c.surfaceMuted }]}>
        {s.image_url || s.video_url ? (
          <ServiceMedia imageUrl={s.image_url} videoUrl={s.video_url} height={48} showPlay={false} />
        ) : null}
      </View>
      <View style={styles.flex}>
        <Text style={[styles.name, !s.active && { color: c.textMuted }]} numberOfLines={1}>
          {s.name}
        </Text>
        <Muted style={{ fontSize: 14 }}>
          {[formatDuration(s.duration_min), formatPrice(s.price), modalityLabel(s)].filter(Boolean).join(' · ')}
        </Muted>
        <StatusBadges s={s} />
        {p.problem ? <Text style={{ color: c.warning, fontSize: 13 }}>⚠ {p.problem}</Text> : null}
      </View>
    </>
  );
  return (
    <View
      style={[
        styles.row,
        { backgroundColor: c.surface, borderColor: p.selected ? c.primary : c.border },
        styles.rowWide,
      ]}>
      {p.selecting ? (
        <Pressable
          accessibilityRole="checkbox"
          accessibilityState={{ checked: p.selected }}
          onPress={p.onToggleSelect}
          style={styles.rowMain}>
          {body}
        </Pressable>
      ) : p.compact ? (
        <>
          <Pressable accessibilityRole="button" accessibilityLabel={`Editar ${s.name}`} onPress={p.onEdit} style={styles.rowMain}>
            {body}
          </Pressable>
          <MiniButton label="⋯" accessibilityLabel={`Mais ações: ${s.name}`} onPress={p.onMenu} />
        </>
      ) : (
        <>
          <View style={styles.rowMain}>{body}</View>
          <Actions p={p} />
        </>
      )}
    </View>
  );
}

/** Cartão com foto: bom para ver como o serviço aparece para o paciente. */
function ServiceTile(p: ItemProps) {
  const c = usePalette();
  const { s } = p;
  const content = (
    <>
      <View style={[styles.tileMedia, { backgroundColor: c.surfaceMuted }]}>
        {s.image_url || s.video_url ? (
          <ServiceMedia imageUrl={s.image_url} videoUrl={s.video_url} height={130} showPlay={false} />
        ) : (
          <Text style={{ color: c.textMuted }}>Sem foto</Text>
        )}
        {p.selecting ? (
          <View style={styles.tileCheck}>
            <CheckMark checked={p.selected} />
          </View>
        ) : null}
      </View>
      <View style={{ gap: 2, padding: Space.md, paddingBottom: 0 }}>
        <Text style={[styles.name, !s.active && { color: c.textMuted }]} numberOfLines={2}>
          {s.name}
        </Text>
        <Muted style={{ fontSize: 14 }}>{[formatDuration(s.duration_min), formatPrice(s.price)].filter(Boolean).join(' · ')}</Muted>
        <StatusBadges s={s} />
        {p.problem ? <Text style={{ color: c.warning, fontSize: 13 }}>⚠ {p.problem}</Text> : null}
      </View>
    </>
  );
  return (
    <View style={[styles.tile, { backgroundColor: c.surface, borderColor: p.selected ? c.primary : c.border }]}>
      {p.selecting ? (
        <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: p.selected }} onPress={p.onToggleSelect}>
          {content}
        </Pressable>
      ) : (
        content
      )}
      {p.selecting ? (
        <View style={{ height: Space.md }} />
      ) : (
        <View style={{ padding: Space.md }}>
          <Actions p={p} start />
        </View>
      )}
    </View>
  );
}

/** Menu "⋯" (celular): todas as ações de um serviço, com botões grandes. */
function ActionsSheet({ p, onClose }: { p: ItemProps; onClose: () => void }) {
  const { s } = p;
  const run = (fn: () => void) => () => {
    onClose();
    fn();
  };
  return (
    <Sheet visible title={s.name} onClose={onClose}>
      <Button label="Editar" variant="secondary" onPress={run(p.onEdit)} />
      <Button label="⧉ Clonar (criar uma cópia)" variant="secondary" onPress={run(p.onClone)} />
      {s.active ? (
        <Button label={s.public_visible ? 'Tirar do link de agendamento' : 'Pôr no link de agendamento'} variant="secondary" onPress={run(p.onLink)} />
      ) : null}
      <Button label={s.active ? 'Desativar' : 'Ativar'} variant="secondary" onPress={run(p.onActive)} />
      {p.order?.up ? <Button label="↑ Mover para cima" variant="secondary" onPress={run(p.order.up)} /> : null}
      {p.order?.down ? <Button label="↓ Mover para baixo" variant="secondary" onPress={run(p.order.down)} /> : null}
      <DangerButton label="Excluir" loading={false} onPress={run(p.onDelete)} />
    </Sheet>
  );
}

/** Confirmação de exclusão (um ou vários). Os que têm agendamento podem ser desativados. */
function DeleteSheet({
  services,
  onClose,
}: {
  services: Service[];
  onClose: (message?: string, tone?: Message['tone']) => void;
}) {
  const c = usePalette();
  const [busy, setBusy] = useState(false);
  const [blocked, setBlocked] = useState<{ list: Service[]; deleted: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const one = services.length === 1;

  const run = async () => {
    setBusy(true);
    setError(null);
    const deleted: Service[] = [];
    const kept: Service[] = [];
    for (const s of services) {
      const { error: e } = await supabase.from('procedures').delete().eq('id', s.id);
      if (!e) deleted.push(s);
      else if (e.code === '23503') kept.push(s);
      else {
        setBusy(false);
        setError(`Não foi possível excluir “${s.name}”. ${e.message}`);
        return;
      }
    }
    await releaseImages(deleted.map((s) => s.image_url));
    setBusy(false);
    if (kept.length) setBlocked({ list: kept, deleted: deleted.length });
    else onClose(one ? `“${services[0].name}” excluído.` : `${deleted.length} serviços excluídos.`);
  };

  const deactivate = async () => {
    if (!blocked) return;
    setBusy(true);
    const { error: e } = await supabase.from('procedures').update({ active: false }).in('id', blocked.list.map((s) => s.id));
    setBusy(false);
    if (e) setError('Não foi possível desativar. Tente novamente.');
    else onClose(`${blocked.deleted ? `${blocked.deleted} excluído(s). ` : ''}${blocked.list.length} desativado(s), com o histórico guardado.`);
  };

  return (
    <Sheet
      visible
      title={blocked ? 'Alguns não puderam ser excluídos' : one ? 'Excluir serviço?' : `Excluir ${services.length} serviços?`}
      onClose={() => onClose(blocked ? 'Exclusão concluída em parte.' : undefined, 'warning')}
      footer={
        blocked ? (
          <>
            <Button label="Desativar esses" loading={busy} onPress={deactivate} />
            <Button label="Deixar como está" variant="secondary" onPress={() => onClose(`${blocked.deleted} excluído(s).`, 'warning')} />
          </>
        ) : (
          <>
            <DangerButton label={one ? 'Sim, excluir' : `Sim, excluir os ${services.length}`} loading={busy} onPress={run} />
            <Button label="Não" variant="secondary" disabled={busy} onPress={() => onClose()} />
          </>
        )
      }>
      {blocked ? (
        <>
          <Muted>
            {blocked.list.length === 1 ? 'Este serviço já tem agendamentos' : 'Estes serviços já têm agendamentos'} e por isso não
            pode(m) ser excluído(s). Você pode desativar: some do link e da agenda, mas o histórico fica guardado.
          </Muted>
          {blocked.list.map((s) => (
            <Text key={s.id} style={{ fontWeight: '600' }}>
              • {s.name}
            </Text>
          ))}
        </>
      ) : (
        <>
          <Muted>Não dá para desfazer. Se já houver agendamentos, prefira desativar.</Muted>
          {services.slice(0, 12).map((s) => (
            <Text key={s.id} style={{ fontWeight: '600', color: c.text }}>
              • {s.name}
            </Text>
          ))}
          {services.length > 12 ? <Muted>… e mais {services.length - 12}.</Muted> : null}
        </>
      )}
      {error ? <Notice tone="danger">{error}</Notice> : null}
    </Sheet>
  );
}

// ---------------------------------------------------------------------
// Peças pequenas da lista
// ---------------------------------------------------------------------

function SearchInput({ value, onChangeText }: { value: string; onChangeText: (t: string) => void }) {
  const c = usePalette();
  const fonts = useBrandFonts();
  return (
    <TextInput
      value={value}
      onChangeText={onChangeText}
      placeholder="Buscar serviço…"
      placeholderTextColor={c.textMuted}
      accessibilityLabel="Buscar serviço"
      autoCorrect={false}
      style={[styles.searchInput, { color: c.text }, fonts && { fontFamily: fonts.regular }]}
    />
  );
}

/** Botão pequeno (ações da lista). `bare` = só o texto, sem borda. */
function MiniButton({
  label,
  onPress,
  tone = 'default',
  disabled,
  bare,
  accessibilityLabel,
}: {
  label: string;
  onPress: () => void;
  tone?: 'default' | 'primary' | 'danger';
  disabled?: boolean;
  bare?: boolean;
  accessibilityLabel?: string;
}) {
  const c = usePalette();
  const color = tone === 'primary' ? c.primaryText : tone === 'danger' ? c.danger : c.text;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      disabled={disabled}
      onPress={onPress}
      hitSlop={4}
      style={({ pressed }) => [
        styles.mini,
        bare
          ? { paddingHorizontal: Space.sm }
          : {
              backgroundColor: tone === 'primary' ? c.primary : c.surface,
              borderColor: tone === 'primary' ? c.primary : tone === 'danger' ? c.danger : c.border,
              borderWidth: 1,
            },
        (disabled || pressed) && { opacity: disabled ? 0.4 : 0.8 },
      ]}>
      <Text style={[styles.miniText, { color: bare ? c.primary : color }]}>{label}</Text>
    </Pressable>
  );
}

/** Filtro em formato de pílula. */
function Pill({
  label,
  selected,
  onPress,
  tone,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
  tone?: 'warning';
}) {
  const c = usePalette();
  const fg = selected ? c.primaryText : tone === 'warning' ? c.warning : c.text;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={[
        styles.pill,
        {
          backgroundColor: selected ? c.primary : tone === 'warning' ? c.warningSoft : c.surface,
          borderColor: selected ? c.primary : c.border,
        },
      ]}>
      <Text style={[styles.miniText, { color: fg }]}>{label}</Text>
    </Pressable>
  );
}

function Segment({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  const c = usePalette();
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={[styles.segmentItem, { backgroundColor: selected ? c.primarySoft : 'transparent' }]}>
      <Text style={[styles.miniText, { color: selected ? c.primary : c.textMuted }]}>{label}</Text>
    </Pressable>
  );
}

function CheckMark({ checked }: { checked: boolean }) {
  const c = usePalette();
  return (
    <View
      style={[styles.check, { borderColor: checked ? c.primary : c.border, backgroundColor: checked ? c.primary : c.surface }]}>
      {checked ? <Text style={{ color: c.primaryText, fontWeight: '700' }}>✓</Text> : null}
    </View>
  );
}

function OrderButtons({
  order,
  horizontal,
}: {
  order: { up: (() => void) | null; down: (() => void) | null };
  horizontal?: boolean;
}) {
  return (
    <View style={{ flexDirection: horizontal ? 'row' : 'column', gap: Space.xs }}>
      <OrderButton label={horizontal ? '←' : '↑'} name="Mover para cima" onPress={order.up} />
      <OrderButton label={horizontal ? '→' : '↓'} name="Mover para baixo" onPress={order.down} />
    </View>
  );
}

function OrderButton({ label, name, onPress }: { label: string; name: string; onPress: (() => void) | null }) {
  const c = usePalette();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={name}
      disabled={!onPress}
      onPress={onPress ?? undefined}
      hitSlop={6}
      style={[styles.orderBtn, { borderColor: c.border, opacity: onPress ? 1 : 0.3 }]}>
      <Text style={{ color: c.text, fontWeight: '700' }}>{label}</Text>
    </Pressable>
  );
}

/** Botão vermelho para confirmar exclusão (texto sempre legível, no claro e no escuro). */
function DangerButton({ label, loading, onPress }: { label: string; loading: boolean; onPress: () => void }) {
  const c = usePalette();
  return (
    <Pressable
      accessibilityRole="button"
      disabled={loading}
      onPress={onPress}
      style={[styles.danger, { backgroundColor: c.dangerSoft, borderColor: c.danger, opacity: loading ? 0.6 : 1 }]}>
      <Text style={{ color: c.danger, fontSize: 17, fontWeight: '700' }}>{loading ? 'Excluindo…' : label}</Text>
    </Pressable>
  );
}

// ---------------------------------------------------------------------
// Formulário (novo, editar ou clonar)
// ---------------------------------------------------------------------

function ServiceForm({
  clinicId,
  service,
  source,
  data,
  onClose,
}: {
  clinicId: string;
  /** Editando este serviço (null = criando um novo). */
  service: Service | null;
  /** Clonando: o formulário começa com os dados deste serviço. */
  source: Service | null;
  data: Data;
  onClose: (message?: string) => void;
}) {
  const c = usePalette();
  const { width } = useWindowDimensions();
  const twoColumns = width >= 900;
  const base = service ?? source; // de onde vêm os valores iniciais
  const [name, setName] = useState(source ? `${source.name} (cópia)` : (service?.name ?? ''));
  const [description, setDescription] = useState(base?.description ?? '');
  const [duration, setDuration] = useState(String(base?.duration_min ?? 60));
  const [price, setPrice] = useState(base?.price != null ? String(base.price).replace('.', ',') : '');
  const [allowsClinic, setAllowsClinic] = useState(base?.allows_clinic ?? true);
  const [allowsHome, setAllowsHome] = useState(base?.allows_home_care ?? false);
  const [requiresRoom, setRequiresRoom] = useState(base?.requires_room ?? data.rooms.length > 0);
  const [visible, setVisible] = useState(base?.public_visible ?? true);
  const [active, setActive] = useState(base?.active ?? true);
  const [imageUrl, setImageUrl] = useState(base?.image_url ?? null);
  const [video, setVideo] = useState(base?.video_url ?? '');
  const [profIds, setProfIds] = useState<string[]>(
    base ? (data.profBy[base.id] ?? []) : data.professionals.filter((p) => p.active).map((p) => p.id),
  );
  const [roomIds, setRoomIds] = useState<string[]>(base ? (data.roomBy[base.id] ?? []) : []);
  const [prep, setPrep] = useState(base?.prep_instructions ?? '');
  const [care, setCare] = useState(base?.care_instructions ?? '');
  const [anamneseId, setAnamneseId] = useState(base?.anamnese_template_id ?? null);
  // Imagens enviadas neste formulário que ainda não foram salvas (apagadas se o usuário cancelar).
  const [pending, setPending] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const durationNum = Number(duration);
  const priceNum = price.trim() ? Number(price.replace(/\./g, '').replace(',', '.')) : null;
  const videoId = youTubeId(video);
  const errors = {
    name: name.trim().length < 2 ? 'Informe o nome do serviço.' : null,
    duration:
      !Number.isInteger(durationNum) || durationNum < 5 || durationNum > 720 ? 'Entre 5 e 720 minutos.' : null,
    price: priceNum != null && (!Number.isFinite(priceNum) || priceNum < 0) ? 'Valor inválido. Ex.: 150,00' : null,
    video: video.trim() && !videoId ? 'Cole um link do YouTube (youtube.com/watch?v=… ou youtu.be/…).' : null,
    modality: !allowsClinic && !allowsHome ? 'Marque pelo menos um local de atendimento.' : null,
    description: description.length > 600 ? 'Máximo de 600 caracteres.' : null,
    prep: prep.length > 3000 ? 'Máximo de 3000 caracteres.' : null,
    care: care.length > 3000 ? 'Máximo de 3000 caracteres.' : null,
  };
  const valid = !Object.values(errors).some(Boolean);
  const [touched, setTouched] = useState(false);
  const show = (e: string | null) => (touched ? e : null);

  const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

  const pickImage = async () => {
    setError(null);
    setUploading(true);
    try {
      const url = await pickAndUploadImage(clinicId, 'service');
      if (url) {
        setPending((p) => [...p, url]);
        setImageUrl(url);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setUploading(false);
    }
  };

  const cancel = async () => {
    await Promise.all(pending.map((u) => removeUploadedImage(u)));
    onClose();
  };

  const save = async () => {
    setTouched(true);
    if (!valid) return;
    setSaving(true);
    setError(null);
    const row = {
      clinic_id: clinicId,
      name: name.trim(),
      description: description.trim() || null,
      duration_min: durationNum,
      price: priceNum,
      allows_clinic: allowsClinic,
      allows_home_care: allowsHome,
      requires_room: allowsClinic && requiresRoom,
      public_visible: visible,
      active,
      image_url: imageUrl,
      video_url: videoId ? youTubeWatchUrl(videoId) : null,
      prep_instructions: prep.trim() || null,
      care_instructions: care.trim() || null,
      // Sem a lista (módulo desligado), mantém o que já estava gravado.
      anamnese_template_id: data.anamneses.length
        ? data.anamneses.some((a) => a.id === anamneseId)
          ? anamneseId
          : null
        : (base?.anamnese_template_id ?? null),
    };
    try {
      let id = service?.id;
      if (id) {
        const { error: e } = await supabase.from('procedures').update(row).eq('id', id);
        if (e) throw e;
      } else {
        const nextOrder = data.services.length ? Math.max(...data.services.map((s) => s.sort_order)) + 1 : 0;
        const { data: created, error: e } = await supabase
          .from('procedures')
          .insert({ ...row, sort_order: nextOrder })
          .select('id')
          .single();
        if (e) throw e;
        id = created.id as string;
        // Cópia: entra logo abaixo do original (renumera só quem mudou de lugar).
        if (source) {
          const order = data.services.map((s) => s.id);
          order.splice(order.indexOf(source.id) + 1, 0, id);
          const current = new Map(data.services.map((s) => [s.id, s.sort_order]));
          await Promise.all(
            order.map((sid, i) =>
              current.get(sid) === i ? null : supabase.from('procedures').update({ sort_order: i }).eq('id', sid),
            ),
          );
        }
      }

      // Quem realiza e em quais salas: substitui a lista anterior.
      const d1 = await supabase.from('professional_procedures').delete().eq('procedure_id', id);
      if (d1.error) throw d1.error;
      if (profIds.length) {
        const i1 = await supabase
          .from('professional_procedures')
          .insert(profIds.map((pid) => ({ procedure_id: id, professional_id: pid })));
        if (i1.error) throw i1.error;
      }
      const d2 = await supabase.from('procedure_rooms').delete().eq('procedure_id', id);
      if (d2.error) throw d2.error;
      const rooms = row.requires_room ? roomIds : [];
      if (rooms.length) {
        const i2 = await supabase.from('procedure_rooms').insert(rooms.map((rid) => ({ procedure_id: id, room_id: rid })));
        if (i2.error) throw i2.error;
      }

      // Limpa imagens que não ficaram em uso (a do original continua se a cópia ainda usa).
      await releaseImages([...pending, service?.image_url].filter((u) => u !== imageUrl));
      onClose(service ? 'Serviço atualizado.' : source ? `Cópia criada: “${row.name}”.` : 'Serviço criado.');
    } catch (e) {
      const msg = (e as { message?: string }).message ?? '';
      setError(
        /row-level security|permission/i.test(msg)
          ? 'Somente o gerente da clínica pode alterar serviços.'
          : `Não foi possível salvar. ${msg}`,
      );
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!service) return;
    setSaving(true);
    setError(null);
    const { error: e } = await supabase.from('procedures').delete().eq('id', service.id);
    if (e) {
      setSaving(false);
      setConfirmDelete(false);
      setError(
        e.code === '23503'
          ? 'Este serviço já tem agendamentos e não pode ser excluído. Desligue “Serviço ativo” e salve: ele some do link, mas o histórico fica guardado.'
          : `Não foi possível excluir. ${e.message}`,
      );
      return;
    }
    await releaseImages([...pending, service.image_url]);
    onClose('Serviço excluído.');
  };

  const title = service ? 'Editar serviço' : source ? 'Clonar serviço' : 'Novo serviço';

  // ---- Blocos do formulário ----
  const basics = (
    <Card style={{ gap: Space.md }}>
      <Field label="Nome do serviço" value={name} onChangeText={setName} placeholder="Ex.: Fisioterapia" error={show(errors.name)} />
      <Field
        label="Descrição (opcional)"
        value={description}
        onChangeText={setDescription}
        multiline
        placeholder="O que o paciente precisa saber sobre este serviço"
        hint={`${description.length}/600`}
        error={show(errors.description)}
      />
      <View style={{ gap: Space.xs }}>
        <SectionLabel>Duração</SectionLabel>
        <View style={styles.chips}>
          {DURATIONS.map((d) => (
            <Chip key={d} label={formatDuration(d)} selected={durationNum === d} onPress={() => setDuration(String(d))} />
          ))}
        </View>
        <Field
          label="Minutos"
          value={duration}
          onChangeText={(t) => setDuration(t.replace(/\D/g, ''))}
          keyboardType="number-pad"
          error={show(errors.duration)}
        />
      </View>
      <Field
        label="Preço (opcional)"
        value={price}
        onChangeText={(t) => setPrice(t.replace(/[^\d,.]/g, ''))}
        keyboardType="decimal-pad"
        placeholder="Ex.: 150,00"
        hint="Deixe em branco para não mostrar o preço."
        error={show(errors.price)}
      />
    </Card>
  );

  const media = (
    <Card style={{ gap: Space.md }}>
      <SectionLabel>Foto e vídeo</SectionLabel>
      <Muted>Aparecem para o paciente na hora de escolher o serviço. Use uma foto horizontal (JPG, PNG ou WEBP, até 5 MB).</Muted>
      <ServiceMedia imageUrl={imageUrl} videoUrl={videoId ? youTubeWatchUrl(videoId) : null} height={180} />
      <View style={styles.chips}>
        <MiniButton label={imageUrl ? 'Trocar foto' : 'Escolher foto'} disabled={uploading} onPress={pickImage} />
        {imageUrl ? <MiniButton label="Remover foto" onPress={() => setImageUrl(null)} /> : null}
        {uploading ? <Muted>Enviando…</Muted> : null}
      </View>
      <Field
        label="Link do YouTube (opcional)"
        value={video}
        onChangeText={setVideo}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="url"
        placeholder="https://www.youtube.com/watch?v=…"
        hint={videoId ? 'Vídeo reconhecido ✓' : 'Também vale link de Shorts ou youtu.be.'}
        error={video.trim() && !videoId ? errors.video : null}
      />
    </Card>
  );

  const guidance = (
    <Card style={{ gap: Space.md }}>
      <SectionLabel>Orientações ao paciente</SectionLabel>
      <Field
        label="Preparação (opcional)"
        value={prep}
        onChangeText={setPrep}
        multiline
        placeholder="Ex.: venha com roupa confortável; não use creme no dia; chegue 10 minutos antes"
        hint={`Aparece para o paciente logo depois de agendar pelo link, e a equipe pode reenviar pelo WhatsApp. ${prep.length}/3000`}
        error={show(errors.prep)}
      />
      <Field
        label="Cuidados depois do atendimento (opcional)"
        value={care}
        onChangeText={setCare}
        multiline
        placeholder="Ex.: beba bastante água; evite sol por 48 horas; não lave o cabelo hoje"
        hint={`A equipe envia pelo WhatsApp com um toque, no detalhe do agendamento. ${care.length}/3000`}
        error={show(errors.care)}
      />
      {data.anamneses.length ? (
        <View style={{ gap: Space.xs }}>
          <SectionLabel>Ficha sugerida para este serviço</SectionLabel>
          <Muted>Ao enviar a ficha por link a partir de um agendamento deste serviço, este modelo vem escolhido.</Muted>
          <View style={styles.chips}>
            <Chip label="Nenhuma" selected={!anamneseId} onPress={() => setAnamneseId(null)} />
            {data.anamneses.map((a) => (
              <Chip key={a.id} label={a.name} selected={anamneseId === a.id} onPress={() => setAnamneseId(a.id)} />
            ))}
          </View>
        </View>
      ) : null}
    </Card>
  );

  const availability = (
    <Card style={{ gap: Space.sm }}>
      <SectionLabel>Disponibilidade</SectionLabel>
      <ToggleRow
        label="Disponível no link de agendamento"
        description="Desligado: só a equipe agenda este serviço pelo painel."
        value={visible}
        onChange={setVisible}
      />
      <ToggleRow
        label="Serviço ativo"
        description="Desativado: some do link e da agenda, mas o histórico fica guardado."
        value={active}
        onChange={setActive}
      />
    </Card>
  );

  const place = (
    <Card style={{ gap: Space.sm }}>
      <SectionLabel>Onde é atendido</SectionLabel>
      <Checkbox checked={allowsClinic} onChange={setAllowsClinic}>Na clínica</Checkbox>
      <Checkbox checked={allowsHome} onChange={setAllowsHome}>Residencial (Home Care)</Checkbox>
      {show(errors.modality) ? <Notice tone="danger">{errors.modality}</Notice> : null}
      {allowsClinic ? (
        <>
          <ToggleRow
            label="Precisa de sala"
            description="Ligado: o horário só é oferecido se houver sala livre."
            value={requiresRoom}
            onChange={setRequiresRoom}
          />
          {requiresRoom ? (
            data.rooms.length === 0 ? (
              <Notice tone="warning">A clínica não tem salas cadastradas. Desligue “Precisa de sala” ou cadastre salas.</Notice>
            ) : (
              <View style={{ gap: Space.xs }}>
                <Muted>Em quais salas? (nenhuma marcada = qualquer sala)</Muted>
                {data.rooms.map((r) => (
                  <Checkbox key={r.id} checked={roomIds.includes(r.id)} onChange={() => setRoomIds((l) => toggle(l, r.id))}>
                    {r.name}
                    {r.active ? '' : ' (inativa)'}
                  </Checkbox>
                ))}
              </View>
            )
          ) : null}
        </>
      ) : null}
    </Card>
  );

  const who = (
    <Card style={{ gap: Space.sm }}>
      <SectionLabel>Quem realiza</SectionLabel>
      {data.professionals.length === 0 ? (
        <Notice tone="warning">Nenhum profissional cadastrado. Sem profissional, o serviço não aparece no link.</Notice>
      ) : (
        data.professionals.map((p) => (
          <Checkbox key={p.id} checked={profIds.includes(p.id)} onChange={() => setProfIds((l) => toggle(l, p.id))}>
            {p.name}
            {p.active ? '' : ' (inativo)'}
          </Checkbox>
        ))
      )}
    </Card>
  );

  const danger = service ? (
    confirmDelete ? (
      <Card style={{ gap: Space.sm, borderColor: c.danger }}>
        <Text style={{ color: c.danger, fontWeight: '700' }}>Excluir “{service.name}”?</Text>
        <Muted>Não dá para desfazer. Se já houver agendamentos, prefira desativar.</Muted>
        <DangerButton label="Sim, excluir" loading={saving} onPress={remove} />
        <Button label="Não" variant="secondary" onPress={() => setConfirmDelete(false)} />
      </Card>
    ) : (
      <Pressable accessibilityRole="button" onPress={() => setConfirmDelete(true)} style={styles.deleteLink}>
        <Text style={{ color: c.danger, fontWeight: '600' }}>Excluir serviço</Text>
      </Pressable>
    )
  ) : null;

  // Barra fixa do topo: voltar + título. Barra fixa de baixo: salvar/cancelar.
  const header = (
    <View style={styles.headerRow}>
      <MiniButton label="← Serviços" bare disabled={saving} onPress={cancel} />
      <Text style={[styles.headerTitle, styles.flex]} numberOfLines={1}>
        {title}
        {service ? `: ${service.name}` : ''}
      </Text>
    </View>
  );
  const footer = (
    <View style={{ gap: Space.sm }}>
      {error ? <Notice tone="danger">{error}</Notice> : null}
      {touched && !valid ? <Notice tone="danger">Confira os campos destacados.</Notice> : null}
      <View style={styles.footerRow}>
        <View style={styles.flex}>
          <Button label="Cancelar" variant="secondary" disabled={saving} onPress={cancel} />
        </View>
        <View style={styles.flex}>
          <Button
            label={service ? 'Salvar' : source ? 'Criar cópia' : 'Criar serviço'}
            loading={saving}
            disabled={uploading}
            onPress={save}
          />
        </View>
      </View>
    </View>
  );

  return (
    <Screen wide safeTop={false} header={header} footer={footer}>
      {source ? (
        <Notice tone="success">
          Cópia de “{source.name}”: tudo já vem preenchido (foto, profissionais, salas e orientações). Ajuste o que mudar e toque
          em “Criar cópia”.
        </Notice>
      ) : null}
      <FormColumns
        twoColumns={twoColumns}
        left={
          <>
            {basics}
            {media}
            {guidance}
          </>
        }
        right={
          <>
            {availability}
            {who}
            {place}
            {danger}
          </>
        }
      />
    </Screen>
  );
}

/** No computador, o formulário vira duas colunas; no celular, uma só. */
function FormColumns({ twoColumns, left, right }: { twoColumns: boolean; left: ReactNode; right: ReactNode }) {
  if (!twoColumns)
    return (
      <View style={{ gap: Space.md }}>
        {left}
        {right}
      </View>
    );
  return (
    <View style={styles.columns}>
      <View style={[styles.flex, { flex: 3, gap: Space.md }]}>{left}</View>
      <View style={[styles.flex, { flex: 2, gap: Space.md }]}>{right}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, gap: 2, minWidth: 0 },
  // (as cores dos textos vêm do tema, pelo <Text> de components/ui)
  wrap: { flexWrap: 'wrap' },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: Space.sm },
  headerTitle: { fontSize: 20, fontWeight: '700' },
  footerRow: { flexDirection: 'row', gap: Space.sm },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Space.xs,
    minHeight: 42,
    borderWidth: 1,
    borderRadius: Radius.md,
    paddingLeft: Space.md,
  },
  searchInput: { flex: 1, minHeight: 40, fontSize: 16, minWidth: 0 },
  segment: { flexDirection: 'row', borderWidth: 1, borderRadius: Radius.md, padding: 2 },
  segmentItem: { minHeight: 34, paddingHorizontal: Space.md, borderRadius: Radius.sm, justifyContent: 'center' },
  divider: { width: 1, height: 24, marginHorizontal: Space.xs },
  pill: { minHeight: 36, paddingHorizontal: Space.md, borderRadius: Radius.pill, borderWidth: 1, justifyContent: 'center' },
  mini: { minHeight: 36, paddingHorizontal: Space.md, borderRadius: Radius.sm, alignItems: 'center', justifyContent: 'center' },
  miniText: { fontSize: 14, fontWeight: '600' },
  row: { borderWidth: 1, borderRadius: Radius.md, padding: Space.md, gap: Space.sm },
  rowWide: { flexDirection: 'row', alignItems: 'center' },
  rowMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: Space.md, minWidth: 0 },
  rowThumb: { width: 72, height: 48, borderRadius: Radius.sm, overflow: 'hidden' },
  name: { fontSize: 16, fontWeight: '700' },
  badges: { flexDirection: 'row', flexWrap: 'wrap', gap: Space.xs, marginTop: 2 },
  actions: { flexDirection: 'row', gap: Space.xs, justifyContent: 'flex-end' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: Space.md },
  tile: { borderWidth: 1, borderRadius: Radius.lg, overflow: 'hidden', flexGrow: 1 },
  tileMedia: { height: 130, alignItems: 'center', justifyContent: 'center' },
  tileCheck: { position: 'absolute', top: Space.sm, left: Space.sm },
  check: { width: 24, height: 24, borderRadius: 6, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  orderBtn: { width: 36, height: 32, borderWidth: 1, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: Space.sm, alignItems: 'center' },
  columns: { flexDirection: 'row', gap: Space.md, alignItems: 'flex-start' },
  deleteLink: { alignSelf: 'center', padding: Space.sm },
  danger: { minHeight: 52, borderRadius: Radius.md, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
});
