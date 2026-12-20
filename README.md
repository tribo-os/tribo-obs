# Gravador do Tribo

Crie uma cena e escolha uma fonte no painel Fontes: desktop inteiro, janela ou área marcada com o mouse. Atualize a prévia para conferir um quadro da fonte. O painel Mixer configura a entrada e o volume, e o painel Controles inicia a gravação.

O FFmpeg salva a gravação em MP4 com o manifesto de vídeo do Saci em `Workspace/Videos/Tutoriais`. O serviço usa o retângulo visível da fonte e registra o que estiver naquele recorte durante a gravação. As fontes de áudio OSS e as câmeras V4L2 disponíveis são as que a sessão local tem permissão para ler.
