# FreeAviator

Jogo gratuito estilo aviator, criado por Felipe Domiciano de Menezes, em que o
multiplicador do avião gera **pontos para ranking** — sem dinheiro, sem
prêmios, sem depósito e sem prejuízo para o jogador.

## Como funciona

- Todo mundo começa com **0 pontos** a cada rodada.
- Ao apertar **Decolar**, o botão muda para **Pular** durante o voo.
- Pular de paraquedas antes da queda garante os pontos do multiplicador do
  momento do salto (**1,00x = 100 pontos**).
- Se não pular e o avião cair, a rodada vale **0** — o recorde já salvo
  continua.
- O ranking salva automaticamente a maior pontuação de cada pessoa.
- Ranking geral e ranking entre amigos, rodadas individuais e histórico da
  melhor pontuação por pessoa.
- Conta com login e cadastro antes do jogo; ranking, histórico e recorde
  ficam ligados à conta.
- Acesso de gestor com configurações do jogo (velocidade do voo, frequência
  das quedas, pontos por 1,00x, pausa para manutenção e ranking).
- Visual com aviãozinho vermelho sobre fundo preto, com arte própria.

## Estado do projeto

O FreeAviator segue o padrão Leaf Tech:

- **Frontend** no GitHub Pages, publicado direto da `main`:
  https://domfelipe96.github.io/FreeAviator/
- **Backend** em `backend/` (Node), pronto para o Render, validando conta,
  rodadas, queda, ranking e gestor no servidor.
- **MongoDB Atlas** próprio do FreeAviator para contas, sessões, rodadas,
  ranking e configurações.
- **Brevo** para recuperação de senha por código, com chave separada.

Somente quem tem cadastro joga, também no Pages. Enquanto o serviço do
backend não estiver provisionado, a página avisa honestamente que o
cadastro está sendo ativado e não permite jogar sem conta. A URL da API
fica centralizada em `config.js`.

## Segurança

- Repositório público para o GitHub Pages, sem nenhum segredo no código;
  escrita restrita ao dono.
- Backend com o mínimo de dependências: somente o driver oficial do
  MongoDB; o resto usa a biblioteca padrão do Node.
- Nenhum segredo neste repositório: senhas, chaves de API e tokens ficam
  somente em configuração secreta do servidor (ver `.env.example`).
- Senhas de jogadores guardadas só como hash com salt no servidor; sessões e
  códigos de recuperação também só como hash, com expiração.
- Queda da rodada sorteada e validada no servidor, sem revelar ao cliente
  quando ela acontece.
- Detalhes em [SECURITY.md](SECURITY.md) e em
  [docs/arquitetura-e-seguranca.md](docs/arquitetura-e-seguranca.md).

## Documentação

- [Regras do jogo](docs/regras-do-jogo.md)
- [Arquitetura e segurança](docs/arquitetura-e-seguranca.md)
- [Como contribuir](CONTRIBUTING.md)

## Licença

Projeto pessoal, todos os direitos reservados. Nenhuma parte pode ser
copiada ou reutilizada sem autorização do autor.
