// ============================================================================
// API DO PRONTUÁRIO — ponte entre as telas e as funções do banco
// ----------------------------------------------------------------------------
// Todas as leituras e gravações passam por funções (rpc) que conferem a
// permissão e anotam o acesso (veja a migration 20261127000000_modulo_pacientes).
// Aqui só chamamos essas funções e traduzimos os códigos de erro.
// ============================================================================
import { portalBaseUrl, supabase } from '@/lib/supabase';

import type { Answers, FormField, RecordTemplate, TemplateKind } from './types';

export type PatientListItem = {
  id: string;
  full_name: string;
  phone: string | null;
  email: string | null;
  status: string;
  last_visit: string | null;
  next_visit: string | null;
  /** Pode abrir o prontuário? (dono, ou profissional que atendeu) */
  can_view: boolean;
  entries: number | null;
  has_intake: boolean | null;
  /** Atendido por mim (profissional). */
  mine: boolean;
};

export type Addendum = { id: string; body: string; author_name: string; created_at: string };

export type RecordEntry = {
  id: string;
  kind: TemplateKind;
  title: string;
  template_id: string | null;
  fields: FormField[];
  answers: Answers;
  notes: string | null;
  appointment_id: string | null;
  professional_id: string | null;
  source: 'equipe' | 'link';
  status: 'rascunho' | 'assinado';
  signed_at: string | null;
  signed_name: string | null;
  /** Fui eu que escrevi? */
  mine: boolean;
  created_at: string;
  updated_at: string;
  addenda: Addendum[];
};

export type PatientAppointment = {
  id: string;
  starts_at: string;
  status: string;
  modality: string;
  procedure_name: string;
  professional_name: string;
};

export type PatientRecord = {
  contact: {
    id: string;
    full_name: string;
    email: string | null;
    phone: string | null;
    status: string;
    insurance: string | null;
    notes: string | null;
    health_consent_at: string | null;
    created_at: string;
  };
  is_owner: boolean;
  can_write: boolean;
  entries: RecordEntry[];
  appointments: PatientAppointment[];
  /** Só o dono da clínica recebe. */
  access_log: { user_name: string | null; action: string; at: string }[] | null;
};

const ERRORS: Record<string, string> = {
  FORBIDDEN: 'Você não tem acesso a este prontuário. Só o dono da clínica e os profissionais que atenderam este paciente podem abrir.',
  MODULE_DISABLED: 'O módulo Pacientes não está ativo para esta clínica.',
  NOT_FOUND: 'Registro não encontrado.',
  RECORD_SIGNED: 'Este registro já foi assinado e não pode ser alterado. Use “Adicionar adendo”.',
  NOT_SIGNED: 'Assine o registro antes de adicionar um adendo.',
  TEMPLATE_NOT_FOUND: 'Este modelo de ficha não existe mais.',
  INVALID_APPOINTMENT: 'O atendimento escolhido não é deste paciente.',
  REQUIRED_FIELD: 'Há perguntas obrigatórias sem resposta.',
  INVALID_ANSWER: 'Alguma resposta está em formato inválido.',
  // Link do paciente (tela pública)
  INTAKE_NOT_FOUND: 'Este link não existe ou foi desativado. Peça um novo link à clínica.',
  INTAKE_USED: 'Esta ficha já foi preenchida e enviada. Obrigado!',
  INTAKE_EXPIRED: 'Este link venceu. Peça um novo link à clínica.',
  CONSENT_REQUIRED: 'Para enviar, marque a autorização de uso dos seus dados de saúde.',
  // Fotos
  PHOTO_CONSENT_REQUIRED: 'Registre primeiro a autorização do registro fotográfico.',
  INVALID_PHOTO: 'A foto não chegou inteira. Tente enviar de novo.',
  PHOTO_DELETE_FORBIDDEN: 'Só quem tirou a foto pode apagar, e no mesmo dia. Depois disso, só o dono da clínica.',
  TOO_MANY_LABELS: 'Use no máximo 80 etiquetas.',
};

export class RecordError extends Error {
  constructor(
    public code: string,
    /** Para REQUIRED_FIELD / INVALID_ANSWER: id da pergunta. */
    public fieldId?: string,
  ) {
    super(ERRORS[code] ?? 'Não foi possível concluir agora. Verifique sua conexão e tente novamente.');
  }
}

function toError(error: { message?: string }): RecordError {
  const msg = error.message ?? '';
  const field = msg.match(/(REQUIRED_FIELD|INVALID_ANSWER):(\w+)/);
  if (field) return new RecordError(field[1], field[2]);
  // O mais longo primeiro: "INTAKE_NOT_FOUND" também contém "NOT_FOUND".
  const code = Object.keys(ERRORS)
    .sort((x, y) => y.length - x.length)
    .find((k) => msg.includes(k));
  return new RecordError(code ?? 'UNKNOWN');
}

export async function listPatients(clinicId: string, search: string): Promise<PatientListItem[]> {
  const { data, error } = await supabase.rpc('record_patient_list', { p_clinic_id: clinicId, p_search: search || null });
  if (error) throw toError(error);
  return (data ?? []) as PatientListItem[];
}

export async function fetchRecord(contactId: string): Promise<PatientRecord> {
  const { data, error } = await supabase.rpc('patient_record', { p_contact_id: contactId });
  if (error) throw toError(error);
  return data as PatientRecord;
}

export async function fetchActiveTemplates(clinicId: string): Promise<RecordTemplate[]> {
  const { data, error } = await supabase
    .from('record_templates')
    .select('*')
    .eq('clinic_id', clinicId)
    .eq('active', true)
    .order('sort_order')
    .order('name');
  if (error) throw toError(error);
  return (data ?? []) as RecordTemplate[];
}

export async function saveEntry(input: {
  id: string | null;
  contactId: string;
  kind: TemplateKind;
  templateId: string | null;
  title: string;
  answers: Answers;
  notes: string;
  appointmentId: string | null;
  sign: boolean;
}): Promise<string> {
  const { data, error } = await supabase.rpc('save_record_entry', {
    p_id: input.id,
    p_contact_id: input.contactId,
    p_kind: input.kind,
    p_template_id: input.templateId,
    p_title: input.title,
    p_answers: input.answers,
    p_notes: input.notes,
    p_appointment_id: input.appointmentId,
    p_sign: input.sign,
  });
  if (error) throw toError(error);
  return data as string;
}

export async function deleteDraft(id: string): Promise<void> {
  const { error } = await supabase.rpc('delete_record_draft', { p_id: id });
  if (error) throw toError(error);
}

export async function addAddendum(entryId: string, body: string): Promise<void> {
  const { error } = await supabase.rpc('add_record_addendum', { p_entry_id: entryId, p_body: body });
  if (error) throw toError(error);
}

export async function registerConsent(contactId: string): Promise<void> {
  const { error } = await supabase.rpc('set_health_consent', { p_contact_id: contactId });
  if (error) throw toError(error);
}

// ---------------------------------------------------------------------
// Link para o paciente preencher a anamnese sozinho (pelo celular)
// ---------------------------------------------------------------------

/** Endereço que o paciente abre: <site>/ficha/<código>. */
export function intakeUrl(token: string): string {
  return `${portalBaseUrl()}/ficha/${token}`;
}

/** Gera um link novo (vale `days` dias e só pode ser usado uma vez). */
export async function createIntakeLink(contactId: string, templateId: string, days = 7): Promise<{ token: string; expires_at: string }> {
  const { data, error } = await supabase.rpc('create_intake_link', {
    p_contact_id: contactId,
    p_template_id: templateId,
    p_days: days,
  });
  if (error) throw toError(error);
  return data as { token: string; expires_at: string };
}

export type IntakeLinkStatus = { created_at: string; expires_at: string; used_at: string | null; template_name: string | null };

/** Últimos links enviados a este paciente (só datas — nada das respostas). */
export async function fetchIntakeLinks(contactId: string): Promise<IntakeLinkStatus[]> {
  const { data, error } = await supabase.rpc('intake_links_status', { p_contact_id: contactId });
  if (error) throw toError(error);
  return (data ?? []) as IntakeLinkStatus[];
}

export type PublicIntake = {
  clinic: {
    name: string;
    logo_url: string | null;
    primary_color: string | null;
    secondary_color: string | null;
    font_family: string | null;
    vocabulary: string;
  };
  first_name: string;
  title: string;
  description: string | null;
  fields: FormField[];
  expires_at: string;
};

/** Tela pública: abre a ficha pelo código do link (sem login). */
export async function fetchPublicIntake(token: string): Promise<PublicIntake> {
  const { data, error } = await supabase.rpc('public_intake', { p_token: token });
  if (error) throw toError(error);
  return data as PublicIntake;
}

/** Tela pública: envia as respostas. Vira um registro assinado pelo paciente. */
export async function submitPublicIntake(token: string, answers: Answers, consent: boolean): Promise<void> {
  const { error } = await supabase.rpc('public_intake_submit', { p_token: token, p_answers: answers, p_consent: consent });
  if (error) throw toError(error);
}

export const ACTION_LABEL: Record<string, string> = {
  ver: 'abriu a ficha',
  criar: 'criou um registro',
  editar: 'editou um rascunho',
  assinar: 'assinou um registro',
  adendo: 'adicionou um adendo',
  excluir_rascunho: 'excluiu um rascunho',
  link: 'gerou um link de preenchimento',
  ver_fotos: 'abriu as fotos',
  foto: 'adicionou uma foto',
  excluir_foto: 'apagou uma foto',
  autorizar_fotos: 'registrou a autorização de fotos',
};

// ---------------------------------------------------------------------
// Acompanhamento fotográfico
// ---------------------------------------------------------------------

export type RecordPhoto = {
  id: string;
  path: string;
  thumb_path: string | null;
  label: string | null;
  note: string | null;
  appointment_id: string | null;
  author_name: string | null;
  created_at: string;
  /** Dono: sempre. Quem tirou: só no mesmo dia. */
  can_delete: boolean;
};

export type PhotoData = {
  consent_at: string | null;
  consent_by: string | null;
  /** Lista da clínica (null = usar a lista pronta da área). */
  labels: string[] | null;
  is_owner: boolean;
  can_write: boolean;
  photos: RecordPhoto[];
};

export async function fetchPhotos(contactId: string): Promise<PhotoData> {
  const { data, error } = await supabase.rpc('record_photos_list', { p_contact_id: contactId });
  if (error) throw toError(error);
  return data as PhotoData;
}

/** Registra no prontuário uma foto já enviada (captureRecordPhotos, em lib/upload). */
export async function addPhoto(input: {
  contactId: string;
  path: string;
  thumbPath: string | null;
  label: string | null;
  note: string | null;
  appointmentId: string | null;
}): Promise<void> {
  const { error } = await supabase.rpc('add_record_photo', {
    p_contact_id: input.contactId,
    p_path: input.path,
    p_label: input.label,
    p_note: input.note,
    p_appointment_id: input.appointmentId,
    p_thumb_path: input.thumbPath,
  });
  if (error) throw toError(error);
}

/** Apaga a foto (o banco confere a regra) e depois remove os arquivos do Storage. */
export async function deletePhoto(id: string): Promise<void> {
  const { data, error } = await supabase.rpc('delete_record_photo', { p_id: id });
  if (error) throw toError(error);
  const paths = (data ?? []) as string[];
  if (paths.length) await supabase.storage.from('clinic-records').remove(paths);
}

export async function registerPhotoConsent(contactId: string): Promise<void> {
  const { error } = await supabase.rpc('set_photo_consent', { p_contact_id: contactId });
  if (error) throw toError(error);
}

/** Só o dono da clínica. Lista vazia = volta à lista pronta. */
export async function savePhotoLabels(clinicId: string, labels: string[]): Promise<void> {
  const { error } = await supabase.rpc('set_photo_labels', { p_clinic_id: clinicId, p_labels: labels });
  if (error) throw toError(error);
}

/**
 * Links temporários (1 hora) para mostrar as fotos — o bucket é privado.
 * Devolve um mapa caminho → endereço.
 */
export async function photoUrls(paths: string[]): Promise<Record<string, string>> {
  const unique = [...new Set(paths.filter(Boolean))];
  if (!unique.length) return {};
  const { data, error } = await supabase.storage.from('clinic-records').createSignedUrls(unique, 3600);
  if (error) throw toError(error);
  const out: Record<string, string> = {};
  for (const item of data ?? []) if (item.path && item.signedUrl) out[item.path] = item.signedUrl;
  return out;
}
