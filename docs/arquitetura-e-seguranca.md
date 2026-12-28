# Arquitetura e segurança

## Onde o jogo roda

Padrão Leaf Tech, em planos gratuitos:

- **Frontend:** GitHub Pages, publicado direto da `main` deste repositório,
  em https://domfelipe96.github.io/FreeAviator/. Abre em Entrar/Criar
  conta; somente quem tem cadastro joga. A URL da API fica em `config.js`.
- **Backend:** `backend/` em Node, pronto para um serviço web no Render
  (start `npm start`, porta pela variável `PORT`, health em `/api/health`).
  Única dependência externa: o driver oficial do MongoDB, necessário para
  falar com o Atlas; HTTP, hash de senha, tokens e chamadas à Brevo usam a
  biblioteca padrão do Node.
- **Banco:** MongoDB Atlas próprio do FreeAviator (banco `freeaviator`),
  sem misturar com a Leaf Tech ou o Football Predict. A conexão vem só da
  variável secreta `MONGODB_URI` no Render.
- **E-mail:** Brevo via HTTPS para o código de recuperação, com chave
  separada deste projeto somente em variável secreta do Render.

Backend provisionado como `freeaviator-api` no Render, com
`API_CONFIGURED: true` em `config.js`: a página abre em entrar/criar
conta e não permite jogar sem cadastro.

### Variáveis do Render (somente nomes)

`PORT`, `MONGODB_URI`, `MONGODB_DB`, `ALLOWED_ORIGINS`, `TOKEN_SECRET`,
`OWNER_EMAILS` (e-mails do dono separados por vírgula, o primeiro é o de
gestão; sem ela ninguém é reconhecido como dono), `FREEAVIATOR_BREVO_API_KEY`
e `FREEAVIATOR_BREVO_SENDER_EMAIL`. Valores
reais nunca entram neste repositório; ver `.env.example`. A ponte com o
espaço do Muse não usa nenhum segredo manual (ver abaixo).

### Gestão fora do site oficial

Desde 2026-12-25, por decisão do dono, o acesso de gestor existe somente
no espaço do Muse. O site oficial não tem aba nem ativação de gestor:
toda conta é apenas jogador no link público.

### Conta única (espaço + site oficial)

Desde 2026-12-26, por decisão do dono, espaço do Muse e site oficial
usam o mesmo backend e o mesmo banco: um login só, mesmo recorde,
histórico e ranking nos dois lugares. O servidor do espaço consome esta
API (autenticação, rodadas, ranking e amigos) e a tela de gestão do
espaço sincroniza configurações, estatísticas e o zerar ranking por uma
ponte interna servidor-a-servidor (`/api/internal/*`), recusando
qualquer pedido vindo de navegador (com `Origin`).

A ponte não usa segredo manual: o servidor do espaço gera um par de
chaves Ed25519 e guarda a chave privada só nele. A chave pública
(SPKI DER em base64, fingerprint SHA-256 hex do DER) é registrada nesta
API em `POST /api/space-device/enroll`, autorizado pela sessão do dono
(qualquer um dos dois e-mails dele: o principal ou o de gestão) ou —
antes de a conta oficial existir — por um código de 6 dígitos enviado
somente ao e-mail de gestão (`POST /api/space-device/request-code`, via
Brevo; hash guardado, validade de 10 minutos, uso único, tentativas e
pedidos limitados). O registro é idempotente por fingerprint e fica no
banco oficial (`spaceDevices`), com revogação marcando `revoked` sem
apagar nada; dispositivo revogado não se registra de novo, o espaço
gera uma chave nova.

Cada chamada interna é assinada pelo dispositivo (cabeçalhos
`x-space-device`, `x-space-timestamp`, `x-space-nonce` e
`x-space-signature`; mensagem
`METHOD\nPATH\nTIMESTAMP\nNONCE\nSHA256HEX(corpo bruto)`). A API exige
dispositivo registrado e não revogado, janela de 5 minutos, nonce nunca
reutilizado (gravado em `spaceNonces`) e assinatura válida. Gestão
exige assinatura **e** sessão do dono (um dos dois e-mails dele); a
importação da conta exige só a assinatura, porque a conta pode ainda
não existir aqui, e só aceita um dos dois e-mails do dono com o apelido
dele. Qualquer falha na ponte responde 404, como se a
rota não existisse.

A conta que já existia no espaço é migrada uma única vez pela ponte
(apelido, e-mail, hash da senha, recorde e histórico; nunca a senha em
texto), sem sobrescrever conta existente, e a mesma senha passa a valer
no site oficial. O papel de gestor nunca é gravado nem devolvido por
esta API: ele existe só no espaço, na conta do dono.

## Contas e acesso

- Cadastro com apelido para o ranking, e-mail único e senha.
- Senha guardada somente como hash forte com salt no servidor; nunca em
  texto puro e nunca devolvida ao cliente.
- Sessão lembrada no aparelho sem guardar a senha; token de sessão
  aleatório, guardado no servidor só como hash, com expiração.
- Login com erro genérico, sem revelar se o e-mail existe.
- Recuperação de senha por código de 6 dígitos enviado por e-mail
  transacional via Brevo, com chave separada deste projeto guardada só em
  configuração secreta do servidor. Código só como hash, validade de 30
  minutos, uso único, limite de tentativas e sessões antigas invalidadas
  após a troca.
- Nenhuma conta tem acesso de gestor no site oficial nem na API pública.

## Regras validadas no servidor

- A queda de cada rodada é sorteada no servidor e o momento dela não é
  enviado ao cliente.
- O salto é conferido pelo tempo da rodada no servidor: pular depois da
  queda não garante pontos.
- Configurações gravadas valem para as próximas rodadas, sem alterar uma
  rodada em andamento.

## Repositório

- Público para o GitHub Pages, somente o dono como colaborador e sem
  deploy keys.
- Issues, Projects, Wiki e Discussions desligados.
- GitHub Actions com permissões somente de leitura e ações oficiais.
- Dependabot com alertas e correções de segurança automáticas.
- CI em push na `main` e em pull request, com bloqueio básico de segredos
  versionados por engano.
- `.env.example` somente com nomes de variáveis; valores reais apenas na
  configuração secreta do servidor.
- Varredura de segredos do GitHub com bloqueio de push e proteção da
  `main` contra force-push e exclusão, como nos repositórios públicos do
  Felipe (Leaf Tech e DevFelipe), sem quebrar a publicação do Pages.
