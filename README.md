# Gravador do Tribo

Crie uma cena e escolha uma fonte no painel Fontes: desktop inteiro, janela ou área marcada com o mouse. A prévia acompanha a fonte automaticamente e pode ser ocultada nos controles da fonte. O painel Mixer configura a entrada e o volume, e o painel Controles inicia a gravação.

O FFmpeg salva a gravação em MP4 com o manifesto de vídeo do Saci em `Workspace/Videos/Tutoriais`. O serviço usa o retângulo visível da fonte e registra o que estiver naquele recorte durante a gravação. O mixer identifica as entradas OSS pelo nome. A fonte Câmera do painel usa o acesso autorizado no Firefox; câmeras V4L2 acessíveis também podem ser escolhidas.
