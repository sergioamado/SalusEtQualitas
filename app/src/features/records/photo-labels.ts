// ============================================================================
// ETIQUETAS DAS FOTOS — listas prontas por área
// ----------------------------------------------------------------------------
// A clínica começa com a lista da sua área (vocabulário 'saude' ou 'beleza') e
// pode editar à vontade (botão "Editar etiquetas", só o dono). A lista editada
// fica em clinics.photo_labels; enquanto estiver vazia, vale a lista pronta.
// ============================================================================
import type { Vocabulary } from './vocab';

export const LABEL_PRESETS: { key: string; name: string; labels: string[] }[] = [
  {
    key: 'facial',
    name: 'Estética facial',
    labels: ['Rosto – frente', 'Rosto – perfil direito', 'Rosto – perfil esquerdo', 'Testa', 'Olhos', 'Boca e queixo', 'Pescoço', 'Colo'],
  },
  {
    key: 'corporal',
    name: 'Estética corporal',
    labels: ['Abdômen – frente', 'Abdômen – lateral', 'Costas', 'Glúteos', 'Coxas – frente', 'Coxas – trás', 'Braços', 'Corpo inteiro – frente', 'Corpo inteiro – costas'],
  },
  {
    key: 'fisio',
    name: 'Fisioterapia e postura',
    labels: ['Postura – frente', 'Postura – costas', 'Postura – lateral direita', 'Postura – lateral esquerda', 'Coluna', 'Ombro direito', 'Ombro esquerdo', 'Joelho direito', 'Joelho esquerdo', 'Tornozelo / pé', 'Mão / punho', 'Cicatriz / lesão'],
  },
  {
    key: 'cabelo',
    name: 'Cabelo e couro cabeludo',
    labels: ['Cabelo – frente', 'Cabelo – costas', 'Cabelo – laterais', 'Couro cabeludo – topo', 'Raiz', 'Pontas'],
  },
];

/** Lista que a clínica usa quando ainda não editou a sua. */
export function defaultLabels(vocabulary: Vocabulary | string | null | undefined): string[] {
  const keys = vocabulary === 'beleza' ? ['facial', 'corporal', 'cabelo'] : ['fisio', 'corporal'];
  return LABEL_PRESETS.filter((p) => keys.includes(p.key)).flatMap((p) => p.labels);
}
