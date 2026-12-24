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

Enquanto o backend não estiver provisionado, `config.js` mantém
`API_CONFIGURED: false` e a página mostra que o cadastro está sendo
ativado, sem permitir jogar sem conta. Ao provisionar, confirmar o nome do
serviço, ajustar `API_URL` se necessário e virar a chave para `true`.

### Variáveis do Render (somente nomes)

`PORT`, `MONGODB_URI`, `MONGODB_DB`, `ALLOWED_ORIGINS`,
`FREEAVIATOR_BREVO_API_KEY`, `FREEAVIATOR_BREVO_SENDER_EMAIL` e
`FREEAVIATOR_MANAGER_ACTIVATION_CODE`. Valores reais nunca entram neste
repositório; ver `.env.example`.

### Ativação do gestor

1. Felipe cria a conta dele no jogo com o e-mail de gestão.
2. Um código longo e aleatório é guardado só na variável secreta
   `FREEAVIATOR_MANAGER_ACTIVATION_CODE` no Render.
3. Logado nessa conta, ele informa o código na aba Gestão; o servidor só
   ativa se o e-mail for o do dono e o código conferir.
4. Depois da ativação, apagar ou rotacionar a variável no Render.

Cadastro público nunca nasce gestor e conta comum não acessa nenhuma
função de gestão, nem chamando a API diretamente.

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
- Acesso de gestor restrito à conta do dono, com ativação por código
  secreto do servidor e validação no servidor em toda função de
  configuração. Cadastro comum nunca nasce gestor.

## Regras validadas no servidor

- A queda de cada rodada é sorteada no servidor e o momento dela não é
  enviado ao cliente.
- O salto é conferido pelo tempo da rodada no servidor: pular depois da
  queda não garante pontos.
- Configurações do gestor valem para as próximas rodadas, sem alterar uma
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
