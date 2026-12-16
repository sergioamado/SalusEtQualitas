-- Link de avaliação da clínica (ex.: Google: https://g.page/r/.../review).
-- Usado no botão "Pedir avaliação" do agendamento concluído, que abre o
-- WhatsApp do paciente com a mensagem pronta.
alter table public.clinics
  add column if not exists review_url text
    check (review_url is null or review_url ~* '^https?://\S+$');
