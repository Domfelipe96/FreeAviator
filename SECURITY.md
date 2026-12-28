# Política de segurança

## Versões suportadas

Somente a versão mais recente do FreeAviator recebe correções de segurança.

## Como reportar uma vulnerabilidade

Não abra issue pública com detalhes de vulnerabilidade. Entre em contato
diretamente com o mantenedor, Felipe Domiciano de Menezes
([@Domfelipe96](https://github.com/Domfelipe96)), descrevendo o problema, o
impacto e, se possível, os passos para reproduzir. A resposta inicial é em
até 7 dias.

## Práticas do projeto

- Repositório público para o GitHub Pages, somente o dono como colaborador
  e sem deploy keys. Nenhum segredo no código ou no histórico.
- Issues, Projects, Wiki e Discussions desligados enquanto o projeto é
  pessoal.
- GitHub Actions com permissões somente de leitura por padrão.
- Dependabot com alertas e correções de segurança automáticas.
- Varredura de segredos do GitHub com bloqueio de push.
- Proteção da `main` contra force-push e exclusão.
- CI em todo push na `main` e em toda pull request, incluindo varredura
  básica contra segredos versionados por engano.
- Nenhum segredo no código, em arquivos ou no histórico do Git: chaves e
  senhas vivem apenas em configuração secreta do servidor. Se um segredo
  vazar, ele é rotacionado imediatamente e o histórico é limpo.
- Senhas de jogadores nunca em texto puro: hash forte com salt no servidor.
- Sessões e códigos de recuperação guardados só como hash, com expiração e
  uso único para o código. Com `TOKEN_SECRET` dedicado configurado no
  servidor (nunca derivado da URI do banco), o hash é HMAC-SHA256; sem
  ele, SHA-256 simples como compatibilidade. Configurar/trocar o segredo
  invalida sessões e códigos pendentes.
- Limite de tentativas por IP (último item do `X-Forwarded-For`, o do
  proxy) e por e-mail em login/recuperação, com respostas genéricas que
  não revelam se o e-mail tem cadastro. Frontend sem `innerHTML`: dados
  de usuário entram só via `textContent`.
- Recuperação de senha por código de 6 dígitos enviado por e-mail
  transacional (Brevo), com chave separada deste projeto, resposta genérica
  sem revelar se o e-mail tem cadastro e limite de tentativas.
- E-mails pessoais do dono nunca no código deste repositório público:
  vivem somente na variável de ambiente `OWNER_EMAILS` do servidor
  (lista separada por vírgula, primeiro = gestão). Sem a variável,
  ninguém é reconhecido como dono (fail-closed).
- Gestão somente no espaço do Muse; site oficial e API pública sem
  acesso de gestor para nenhuma conta. A ponte interna do espaço usa
  assinatura Ed25519 de dispositivo registrado (chave privada só no
  servidor do espaço, registro pela sessão do dono ou código de e-mail
  de uso único), com janela de tempo e nonce de uso único — nenhum
  segredo manual compartilhado.
- Backend com CORS restrito à origem do GitHub Pages, limite de tamanho de
  corpo, limite de tentativas em login/cadastro/recuperação, headers de
  segurança e erros genéricos sem detalhes internos.
- Regras do jogo validadas no servidor: queda sorteada sem revelar o
  momento ao cliente e salto conferido pelo tempo da rodada.
- Jogo 100% gratuito, somente pontos para ranking: sem dinheiro, sem
  prêmios, sem compra de pontos e sem conversão de pontos em valor.
