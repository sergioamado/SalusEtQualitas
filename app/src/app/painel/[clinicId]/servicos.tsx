import { Notice, Screen, Title } from '@/components/ui';
import { useClinic } from '@/features/panel/clinic-context';
import { ServicesManager } from '@/features/panel/ServicesManager';

export default function ClinicServicesScreen() {
  const { clinic, canManage } = useClinic();
  // O ServicesManager desenha a própria tela (com barras fixas no topo e embaixo).
  if (canManage) return <ServicesManager clinicId={clinic.id} />;
  return (
    <Screen wide safeTop={false}>
      <Title>Serviços</Title>
      <Notice tone="warning">Somente o gerente da clínica pode cadastrar e alterar serviços.</Notice>
    </Screen>
  );
}
