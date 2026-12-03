// ============================================================================
// ACOMPANHAMENTO FOTOGRÁFICO — aba "Fotos" da ficha do paciente
// ----------------------------------------------------------------------------
// COMO FUNCIONA
// 1) Autorização: foto do corpo é dado sensível (LGPD). Antes da primeira foto,
//    a equipe confirma que o paciente autorizou (fica registrado quem e quando).
// 2) Adicionar: escolhe a etiqueta ("Rosto – frente"…), o atendimento (opcional)
//    e toca em "Tirar foto" (abre a câmera; no site pelo celular também) ou
//    "Da galeria" (até 10 de uma vez). O aparelho comprime antes de enviar.
// 3) Galeria: miniaturas agrupadas por dia, com filtro por etiqueta. Tocar abre a
//    foto grande. As fotos ficam num local PRIVADO: cada visualização usa um
//    link temporário (1 hora), criado na hora.
// 4) Comparar: escolha duas fotos (ou "primeira × última" da mesma etiqueta) e
//    veja lado a lado, com quantos dias se passaram.
// 5) Apagar: quem tirou pode apagar no mesmo dia; depois, só o dono da clínica.
//    Essas regras são conferidas NO BANCO (migration 20261203000000_pacientes_fotos).
// ============================================================================
import { Image } from 'expo-image';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';

import { Sheet } from '@/components/Sheet';
import { Badge, Button, Card, Chip, Field, Loading, Muted, Notice, SectionLabel, Text } from '@/components/ui';
import { Radius, Space, usePalette } from '@/constants/theme';
import { formatDateTimeLong } from '@/lib/format';
import { captureRecordPhotos } from '@/lib/upload';

import {
  addPhoto,
  deletePhoto,
  fetchPhotos,
  photoUrls,
  registerPhotoConsent,
  savePhotoLabels,
  type PatientAppointment,
  type PhotoData,
  type RecordPhoto,
} from './api';
import { defaultLabels, LABEL_PRESETS } from './photo-labels';
import type { VocabWords } from './vocab';

type Props = {
  contactId: string;
  clinicId: string;
  vocabulary: string;
  appointments: PatientAppointment[];
  /** Veio da agenda: as fotos já ficam ligadas a este atendimento. */
  appointmentId: string | null;
  timeZone: string;
  words: VocabWords;
  /** Avisa a ficha que algo mudou (para atualizar o "Quem acessou"). */
  onChanged?: () => void;
};

type Loaded = { data: PhotoData; urls: Record<string, string> };

/** "2026-12-03" no fuso da clínica (para agrupar por dia). */
const dayKey = (iso: string, timeZone: string) =>
  new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    timeZone,
  }).format(new Date(iso));
const dayTitle = (iso: string, timeZone: string) =>
  new Intl.DateTimeFormat('pt-BR', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone,
  }).format(new Date(iso));
const daysBetween = (a: string, b: string) => Math.round(Math.abs(new Date(b).getTime() - new Date(a).getTime()) / 86400000);

export function PatientPhotos(props: Props) {
  const { contactId, clinicId, timeZone, words } = props;
  const c = usePalette();
  const { width } = useWindowDimensions();

  const [version, setVersion] = useState(0);
  const key = `${contactId}|${version}`;
  const [response, setResponse] = useState<{
    key: string;
    loaded?: Loaded;
    error?: string;
  }>();
  const [message, setMessage] = useState<{
    tone: 'success' | 'danger';
    text: string;
  } | null>(null);

  // Formulário de nova foto
  const [label, setLabel] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [appointmentId, setAppointmentId] = useState<string | null>(props.appointmentId);
  const [uploading, setUploading] = useState<string | null>(null);

  // Galeria
  const [filter, setFilter] = useState<string | null>(null);
  const [comparing, setComparing] = useState<string[] | null>(null);
  const [viewing, setViewing] = useState<RecordPhoto | null>(null);
  const [compare, setCompare] = useState<[RecordPhoto, RecordPhoto] | null>(null);
  const [editLabels, setEditLabels] = useState(false);
  const [askConsent, setAskConsent] = useState(false);

  useEffect(() => {
    let active = true;
    fetchPhotos(contactId)
      .then(async (data) => {
        const urls = await photoUrls(data.photos.map((p) => p.thumb_path ?? p.path));
        if (active) setResponse({ key, loaded: { data, urls } });
      })
      .catch((e: Error) => active && setResponse({ key, error: e.message }));
    return () => {
      active = false;
    };
  }, [contactId, key]);

  const current = response?.key === key ? response : response?.loaded ? response : undefined;
  const refresh = (text?: string) => {
    if (text) setMessage({ tone: 'success', text });
    setVersion((v) => v + 1);
    props.onChanged?.();
  };

  if (!current) return <Loading label="Abrindo as fotos…" />;
  if (current.error || !current.loaded) return <Notice tone="danger">{current.error ?? 'Erro ao carregar.'}</Notice>;
  const { data, urls } = current.loaded;
  const labels = data.labels?.length ? data.labels : defaultLabels(props.vocabulary);
  // As etiquetas já usadas com este paciente vêm primeiro (as fotos já vêm da mais nova).
  const used = [...new Set(data.photos.map((p) => p.label).filter((l): l is string => !!l))];
  const labelChoices = [...used, ...labels.filter((l) => !used.includes(l))];
  const labelChips = (
    <>
      <SmallChip label="Sem etiqueta" selected={!label} onPress={() => setLabel(null)} />
      {labelChoices.map((l) => (
        <SmallChip key={l} label={l} selected={label === l} onPress={() => setLabel(l)} />
      ))}
    </>
  );

  const upload = async (source: 'camera' | 'library') => {
    setMessage(null);
    setUploading(source === 'camera' ? 'Enviando a foto…' : 'Enviando as fotos…');
    try {
      const files = await captureRecordPhotos(clinicId, contactId, source);
      for (const f of files) {
        await addPhoto({
          contactId,
          path: f.path,
          thumbPath: f.thumbPath,
          label,
          note: note.trim() || null,
          appointmentId,
        });
      }
      if (files.length) {
        setNote('');
        refresh(files.length === 1 ? 'Foto guardada.' : `${files.length} fotos guardadas.`);
      }
    } catch (e) {
      setMessage({ tone: 'danger', text: (e as Error).message });
    } finally {
      setUploading(null);
    }
  };

  // ---- Filtro e agrupamento por dia ----
  const counts = new Map<string, number>();
  for (const p of data.photos) if (p.label) counts.set(p.label, (counts.get(p.label) ?? 0) + 1);
  const shown = data.photos.filter((p) => !filter || p.label === filter);
  const groups: { key: string; title: string; photos: RecordPhoto[] }[] = [];
  for (const p of shown) {
    const k = dayKey(p.created_at, timeZone);
    let g = groups.find((x) => x.key === k);
    if (!g) groups.push((g = { key: k, title: dayTitle(p.created_at, timeZone), photos: [] }));
    g.photos.push(p);
  }
  const apptName = (id: string | null) => {
    const a = id ? props.appointments.find((x) => x.id === id) : null;
    return a ? a.procedure_name : null;
  };
  const columns = width >= 900 ? 5 : width >= 600 ? 4 : 3;
  const recentAppts = props.appointments.filter((a) => a.status !== 'cancelado').slice(0, 6);

  const tap = (p: RecordPhoto) => {
    if (!comparing) return setViewing(p);
    const next = comparing.includes(p.id) ? comparing.filter((x) => x !== p.id) : [...comparing, p.id].slice(-2);
    setComparing(next);
    if (next.length === 2) {
      const [a, b] = next
        .map((id) => data.photos.find((x) => x.id === id)!)
        .sort((x, y) => x.created_at.localeCompare(y.created_at));
      setCompare([a, b]);
      setComparing(null);
    }
  };
  // Atalho: com uma etiqueta escolhida, compara a primeira e a última foto dela.
  const firstLast = filter && shown.length >= 2 ? ([shown[shown.length - 1], shown[0]] as [RecordPhoto, RecordPhoto]) : null;

  return (
    <View style={{ gap: Space.md }}>
      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}

      {/* 1) Autorização */}
      {data.consent_at ? (
        <Badge
          tone="success"
          label={`Registro fotográfico autorizado em ${formatDateTimeLong(data.consent_at, timeZone)}${data.consent_by ? ` (anotado por ${data.consent_by})` : ''}`}
        />
      ) : (
        <Card style={{ gap: Space.sm }}>
          <Notice tone="warning">
            Antes da primeira foto, registre que o(a) {words.person} autorizou o registro fotográfico. Fotos do corpo são dados
            sensíveis (LGPD).
          </Notice>
          {askConsent ? (
            <>
              <Muted>
                Confirme apenas se o(a) {words.person} autorizou (por escrito, no papel ou por mensagem) que a clínica tire e
                guarde fotos para acompanhar o tratamento. As fotos não são publicadas em lugar nenhum.
              </Muted>
              <Button
                label={`Sim, o(a) ${words.person} autorizou`}
                onPress={async () => {
                  try {
                    await registerPhotoConsent(contactId);
                    setAskConsent(false);
                    refresh('Autorização registrada.');
                  } catch (e) {
                    setMessage({ tone: 'danger', text: (e as Error).message });
                  }
                }}
              />
              <Button label="Voltar" variant="secondary" onPress={() => setAskConsent(false)} />
            </>
          ) : data.can_write ? (
            <Button label="Registrar autorização" variant="secondary" onPress={() => setAskConsent(true)} />
          ) : null}
        </Card>
      )}

      {/* 2) Adicionar fotos */}
      {data.can_write && data.consent_at ? (
        <Card style={{ gap: Space.sm }}>
          <View style={styles.rowBetween}>
            <Text style={styles.cardTitle}>Adicionar fotos</Text>
            {data.is_owner ? (
              <Pressable accessibilityRole="button" onPress={() => setEditLabels(true)} hitSlop={8}>
                <Text style={{ color: c.primary, fontWeight: '600' }}>Editar etiquetas</Text>
              </Pressable>
            ) : null}
          </View>
          <SectionLabel>Etiqueta (qual parte){width < 760 ? '  ·  deslize →' : ''}</SectionLabel>
          {/* Celular: uma linha só, que desliza para o lado. Computador: todas à vista. */}
          {width < 760 ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.scrollRow}>
              {labelChips}
            </ScrollView>
          ) : (
            <View style={styles.wrap}>{labelChips}</View>
          )}
          {recentAppts.length ? (
            <>
              <SectionLabel>Atendimento</SectionLabel>
              <View style={styles.wrap}>
                <SmallChip label="Nenhum" selected={!appointmentId} onPress={() => setAppointmentId(null)} />
                {recentAppts.map((a) => (
                  <SmallChip
                    key={a.id}
                    label={`${a.procedure_name} · ${new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit', timeZone }).format(new Date(a.starts_at))}`}
                    selected={appointmentId === a.id}
                    onPress={() => setAppointmentId(a.id)}
                  />
                ))}
              </View>
            </>
          ) : null}
          <Field
            label="Observação (opcional)"
            value={note}
            onChangeText={setNote}
            maxLength={500}
            placeholder="Ex.: antes da 1ª sessão; luz natural"
          />
          {uploading ? (
            <Loading label={uploading} />
          ) : (
            <View style={styles.wrap}>
              <View style={styles.grow}>
                <Button label="📷 Tirar foto" onPress={() => upload('camera')} />
              </View>
              <View style={styles.grow}>
                <Button label="🖼 Da galeria" variant="secondary" onPress={() => upload('library')} />
              </View>
            </View>
          )}
        </Card>
      ) : null}

      {/* 3) Galeria */}
      <View style={styles.rowBetween}>
        <SectionLabel>Fotos ({data.photos.length})</SectionLabel>
        {data.photos.length >= 2 ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => setComparing(comparing ? null : [])}
            hitSlop={8}
            style={[
              styles.compareBtn,
              {
                borderColor: comparing ? c.primary : c.border,
                backgroundColor: comparing ? c.primarySoft : c.surface,
              },
            ]}>
            <Text
              style={{
                color: comparing ? c.primary : c.text,
                fontWeight: '600',
                fontSize: 14,
              }}>
              {comparing ? 'Cancelar comparação' : '⇆ Comparar antes e depois'}
            </Text>
          </Pressable>
        ) : null}
      </View>
      {comparing ? <Notice tone="success">Toque em duas fotos para ver lado a lado ({comparing.length}/2).</Notice> : null}

      {counts.size ? (
        <View style={styles.wrap}>
          <SmallChip label={`Todas ${data.photos.length}`} selected={!filter} onPress={() => setFilter(null)} />
          {[...counts.entries()].map(([l, n]) => (
            <SmallChip key={l} label={`${l} ${n}`} selected={filter === l} onPress={() => setFilter(l)} />
          ))}
        </View>
      ) : null}
      {firstLast && !comparing ? (
        <Button
          label={`⇆ Comparar a primeira e a última de “${filter}”`}
          variant="secondary"
          onPress={() => setCompare(firstLast)}
        />
      ) : null}

      {data.photos.length === 0 ? <Muted>Nenhuma foto ainda.</Muted> : null}
      {groups.map((g) => (
        <View key={g.key} style={{ gap: Space.sm }}>
          <Text style={{ fontWeight: '700' }}>{g.title}</Text>
          <View style={styles.grid}>
            {g.photos.map((p) => {
              const selected = comparing?.includes(p.id);
              return (
                <Pressable
                  key={p.id}
                  accessibilityRole="button"
                  accessibilityLabel={`Foto ${p.label ?? ''} de ${g.title}`}
                  onPress={() => tap(p)}
                  style={[
                    styles.tile,
                    {
                      width: `${100 / columns - 2}%` as `${number}%`,
                      borderColor: selected ? c.primary : c.border,
                      backgroundColor: c.surfaceMuted,
                    },
                    selected && { borderWidth: 3 },
                  ]}>
                  <Image
                    source={{ uri: urls[p.thumb_path ?? p.path] }}
                    style={styles.thumb}
                    contentFit="cover"
                    transition={150}
                  />
                  <View style={[styles.tileLabel, { backgroundColor: c.surface }]}>
                    <Text numberOfLines={1} style={{ fontSize: 12, fontWeight: '600' }}>
                      {p.label ?? 'Sem etiqueta'}
                    </Text>
                    {apptName(p.appointment_id) ? (
                      <Text numberOfLines={1} style={{ fontSize: 11, color: c.textMuted }}>
                        {apptName(p.appointment_id)}
                      </Text>
                    ) : null}
                  </View>
                </Pressable>
              );
            })}
          </View>
        </View>
      ))}

      {viewing ? (
        <PhotoViewer
          photo={viewing}
          timeZone={timeZone}
          appointment={apptName(viewing.appointment_id)}
          onClose={(text) => {
            setViewing(null);
            if (text) refresh(text);
          }}
        />
      ) : null}
      {compare ? <CompareSheet pair={compare} timeZone={timeZone} onClose={() => setCompare(null)} /> : null}
      {editLabels ? (
        <LabelsSheet
          clinicId={clinicId}
          initial={labels}
          custom={!!data.labels?.length}
          onClose={(text) => {
            setEditLabels(false);
            if (text) refresh(text);
          }}
        />
      ) : null}
    </View>
  );
}

// ---------------------------------------------------------------------
// Foto grande (e apagar)
// ---------------------------------------------------------------------
function PhotoViewer({
  photo,
  timeZone,
  appointment,
  onClose,
}: {
  photo: RecordPhoto;
  timeZone: string;
  appointment: string | null;
  onClose: (message?: string) => void;
}) {
  const c = usePalette();
  const url = useSignedUrl(photo.path);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await deletePhoto(photo.id);
      onClose('Foto apagada.');
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <Sheet visible title={photo.label ?? 'Foto'} onClose={() => onClose()}>
      <View style={[styles.big, { backgroundColor: c.surfaceMuted }]}>
        {url ? (
          <Image source={{ uri: url }} style={StyleSheet.absoluteFill} contentFit="contain" transition={150} />
        ) : (
          <Loading />
        )}
      </View>
      <Muted>
        {formatDateTimeLong(photo.created_at, timeZone)}
        {photo.author_name ? ` · por ${photo.author_name}` : ''}
        {appointment ? ` · ${appointment}` : ''}
      </Muted>
      {photo.note ? <Text style={{ fontSize: 16, lineHeight: 22 }}>{photo.note}</Text> : null}
      {error ? <Notice tone="danger">{error}</Notice> : null}
      {photo.can_delete ? (
        confirm ? (
          <Card style={{ gap: Space.sm, borderColor: c.danger }}>
            <Text style={{ color: c.danger, fontWeight: '700' }}>Apagar esta foto?</Text>
            <Muted>Não dá para desfazer. Fica registrado quem apagou.</Muted>
            <Pressable
              accessibilityRole="button"
              disabled={busy}
              onPress={remove}
              style={[
                styles.danger,
                {
                  backgroundColor: c.dangerSoft,
                  borderColor: c.danger,
                  opacity: busy ? 0.6 : 1,
                },
              ]}>
              <Text style={{ color: c.danger, fontWeight: '700', fontSize: 16 }}>{busy ? 'Apagando…' : 'Sim, apagar'}</Text>
            </Pressable>
            <Button label="Não" variant="secondary" onPress={() => setConfirm(false)} />
          </Card>
        ) : (
          <Pressable
            accessibilityRole="button"
            onPress={() => setConfirm(true)}
            style={{ alignSelf: 'center', padding: Space.sm }}>
            <Text style={{ color: c.danger, fontWeight: '600' }}>Apagar foto</Text>
          </Pressable>
        )
      ) : null}
    </Sheet>
  );
}

// ---------------------------------------------------------------------
// Antes e depois, lado a lado
// ---------------------------------------------------------------------
function CompareSheet({ pair, timeZone, onClose }: { pair: [RecordPhoto, RecordPhoto]; timeZone: string; onClose: () => void }) {
  const c = usePalette();
  const [before, after] = pair;
  const a = useSignedUrl(before.path);
  const b = useSignedUrl(after.path);
  const days = daysBetween(before.created_at, after.created_at);
  return (
    <Sheet visible title="Antes e depois" onClose={onClose}>
      <Muted>
        {days === 0 ? 'Mesmo dia' : days === 1 ? '1 dia entre as fotos' : `${days} dias entre as fotos`}
        {before.label && before.label === after.label ? ` · ${before.label}` : ''}
      </Muted>
      <View style={styles.compareRow}>
        {[
          { p: before, url: a, title: 'Antes' },
          { p: after, url: b, title: 'Depois' },
        ].map(({ p, url, title }) => (
          <View key={p.id} style={styles.compareCol}>
            <Text style={{ fontWeight: '700' }}>{title}</Text>
            <View style={[styles.compareImg, { backgroundColor: c.surfaceMuted }]}>
              {url ? <Image source={{ uri: url }} style={StyleSheet.absoluteFill} contentFit="contain" /> : <Loading />}
            </View>
            <Muted style={{ fontSize: 13 }}>{dayTitle(p.created_at, timeZone)}</Muted>
            {p.label && p.label !== before.label ? <Muted style={{ fontSize: 13 }}>{p.label}</Muted> : null}
          </View>
        ))}
      </View>
    </Sheet>
  );
}

// ---------------------------------------------------------------------
// Editar a lista de etiquetas (só o dono)
// ---------------------------------------------------------------------
function LabelsSheet({
  clinicId,
  initial,
  custom,
  onClose,
}: {
  clinicId: string;
  initial: string[];
  custom: boolean;
  onClose: (message?: string) => void;
}) {
  const c = usePalette();
  const [list, setList] = useState(initial);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const add = (items: string[]) =>
    setList((l) => [
      ...l,
      ...items.filter((x) => x.trim() && !l.some((y) => y.toLowerCase() === x.trim().toLowerCase())).map((x) => x.trim()),
    ]);

  const save = async (labels: string[], text: string) => {
    setBusy(true);
    setError(null);
    try {
      await savePhotoLabels(clinicId, labels);
      onClose(text);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <Sheet
      visible
      title="Etiquetas das fotos"
      onClose={() => onClose()}
      footer={
        <>
          {error ? <Notice tone="danger">{error}</Notice> : null}
          <Button label="Salvar etiquetas" loading={busy} onPress={() => save(list, 'Etiquetas salvas.')} />
          {custom ? (
            <Button
              label="Voltar à lista pronta"
              variant="secondary"
              disabled={busy}
              onPress={() => save([], 'A clínica voltou a usar a lista pronta.')}
            />
          ) : null}
        </>
      }>
      <Muted>A lista vale para toda a clínica. Tirar uma etiqueta daqui não muda as fotos que já usam ela.</Muted>
      <View style={{ gap: Space.xs }}>
        {list.map((l, i) => (
          <View key={l} style={[styles.labelRow, { borderColor: c.border }]}>
            <Text style={{ flex: 1 }}>{l}</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Subir ${l}`}
              disabled={i === 0}
              onPress={() => setList(move(list, i, -1))}
              hitSlop={6}>
              <Text
                style={{
                  color: i === 0 ? c.border : c.textMuted,
                  fontWeight: '700',
                }}>
                ↑
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Tirar ${l}`}
              onPress={() => setList(list.filter((x) => x !== l))}
              hitSlop={6}>
              <Text style={{ color: c.danger, fontWeight: '700' }}>✕</Text>
            </Pressable>
          </View>
        ))}
      </View>
      <View style={styles.wrap}>
        <View style={{ flex: 1, minWidth: 180 }}>
          <Field label="Nova etiqueta" value={draft} onChangeText={setDraft} maxLength={60} placeholder="Ex.: Mão direita" />
        </View>
        <View style={{ alignSelf: 'flex-end' }}>
          <Button
            label="Adicionar"
            variant="secondary"
            disabled={!draft.trim()}
            onPress={() => {
              add([draft]);
              setDraft('');
            }}
          />
        </View>
      </View>
      <SectionLabel>Listas prontas</SectionLabel>
      <Muted>Toque para acrescentar as etiquetas de uma área.</Muted>
      <View style={styles.wrap}>
        {LABEL_PRESETS.map((p) => (
          <Chip key={p.key} label={`+ ${p.name}`} onPress={() => add(p.labels)} />
        ))}
      </View>
    </Sheet>
  );
}

function move<T>(list: T[], i: number, delta: number): T[] {
  const out = [...list];
  [out[i], out[i + delta]] = [out[i + delta], out[i]];
  return out;
}

/** Link temporário de uma foto grande (só é pedido quando ela é aberta). */
function useSignedUrl(path: string): string | null {
  const [state, setState] = useState<{ path: string; url: string } | null>(null);
  useEffect(() => {
    let active = true;
    photoUrls([path])
      .then((m) => active && m[path] && setState({ path, url: m[path] }))
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [path]);
  return state?.path === path ? state.url : null;
}

/** Chip menor que o padrão: cabem muitas etiquetas. */
function SmallChip({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  const c = usePalette();
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={[
        styles.smallChip,
        {
          backgroundColor: selected ? c.primary : c.surface,
          borderColor: selected ? c.primary : c.border,
        },
      ]}>
      <Text
        style={{
          color: selected ? c.primaryText : c.text,
          fontSize: 14,
          fontWeight: '600',
        }}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  scrollRow: { flexDirection: 'row', gap: Space.sm, paddingRight: Space.lg },
  cardTitle: { fontSize: 17, fontWeight: '600' },
  rowBetween: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Space.sm,
    flexWrap: 'wrap',
  },
  wrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Space.sm,
    alignItems: 'center',
  },
  grow: { flexGrow: 1, flexBasis: 0, minWidth: 140 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: '2%', rowGap: Space.sm },
  tile: { borderWidth: 1, borderRadius: Radius.md, overflow: 'hidden' },
  thumb: { width: '100%', aspectRatio: 3 / 4 },
  tileLabel: { paddingHorizontal: 6, paddingVertical: 4 },
  big: {
    width: '100%',
    aspectRatio: 3 / 4,
    maxHeight: 560,
    borderRadius: Radius.md,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  compareBtn: {
    borderWidth: 1,
    borderRadius: Radius.pill,
    paddingHorizontal: Space.md,
    minHeight: 36,
    justifyContent: 'center',
  },
  compareRow: { flexDirection: 'row', gap: Space.sm },
  compareCol: { flex: 1, gap: Space.xs, minWidth: 0 },
  compareImg: {
    width: '100%',
    aspectRatio: 3 / 4,
    borderRadius: Radius.md,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  smallChip: {
    minHeight: 36,
    paddingHorizontal: Space.md,
    borderRadius: Radius.pill,
    borderWidth: 1,
    justifyContent: 'center',
  },
  labelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Space.md,
    borderWidth: 1,
    borderRadius: Radius.sm,
    padding: Space.sm,
  },
  danger: {
    minHeight: 48,
    borderRadius: Radius.md,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
