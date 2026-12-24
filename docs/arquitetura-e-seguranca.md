# Arquitetura e segurança

## Onde o jogo roda hoje

O FreeAviator jogável vive no espaço FreeAviator do Muse, com abas Jogar,
Ranking, Projeto e Gestão. As contas, o ranking, o histórico e as rodadas
ficam no banco de dados do próprio espaço, sem misturar com os bancos dos
outros projetos (MongoDB da Leaf Tech e PostgreSQL do Football Predict).

Este repositório guarda documentação, regras e o padrão de segurança do
projeto, no mesmo padrão dos outros repositórios do Felipe.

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
- Acesso de gestor restrito à conta do dono, com ativação confirmada pelo
  dono do espaço e validação no servidor em toda função de configuração.
  Cadastro comum nunca nasce gestor.

## Regras validadas no servidor

- A queda de cada rodada é sorteada no servidor e o momento dela não é
  enviado ao cliente.
- O salto é conferido pelo tempo da rodada no servidor: pular depois da
  queda não garante pontos.
- Configurações do gestor valem para as próximas rodadas, sem alterar uma
  rodada em andamento.

## Repositório

- Privado, somente o dono como colaborador e sem deploy keys.
- Issues, Projects, Wiki e Discussions desligados.
- GitHub Actions com permissões somente de leitura e ações oficiais.
- Dependabot com alertas e correções de segurança automáticas.
- CI em push na `main` e em pull request, com bloqueio básico de segredos
  versionados por engano.
- `.env.example` somente com nomes de variáveis; valores reais apenas na
  configuração secreta do servidor.
- Observação: em repositório privado no plano gratuito do GitHub, varredura
  de segredos com bloqueio de push e proteção de branch são recursos
  pagos; por isso o CI faz a varredura básica e o acesso fica restrito ao
  dono. Se o repositório um dia ficar público para vitrine, ativar também
  varredura de segredos, bloqueio de push e proteção da `main` contra
  force-push e exclusão, como nos repositórios públicos do Felipe.
