# Dados

Tudo fica em `%LOCALAPPDATA%\PdfReader\library.db` (SQLite).

| Tabela | Conteúdo |
|---|---|
| `books` | Hash, caminho, título, modo, tema, posição, zoom; a capa é um BLOB JPEG |
| `pages_read` | Uma linha por página lida |
| `bookmarks` | Uma linha por página marcada |
| `notes` | Uma nota por página; nota vazia é apagada |

- A identidade do livro é o **SHA-256 do conteúdo**, não o caminho. Por isso mover ou renomear não perde o progresso.
- Um PDF salvo de novo muda de hash. O app pergunta e `accept_changed_file` troca o hash, mantendo o progresso.
- Remover um livro apaga os dados dele em cascata. O PDF fica intacto.
- Mudar o modo do livro também muda o tema: ficção usa sépia, acadêmico usa claro.

## Segurança dos dados

- Journal padrão com `synchronous = FULL`. **Não troque para WAL sem pensar:** copiar só o `library.db` deixaria de ser um backup completo.
- A cada início, depois de `quick_check`, é criado o `library.backup.db`. É só uma geração: após reabrir o app, a cópia anterior já foi substituída.
- Se o banco não abre, nada é sobrescrito e cada comando devolve o erro para a tela.

## Mudar o esquema

A versão está em `PRAGMA user_version` (hoje 1) e é tratada em `Db::open`. Já existem bibliotecas reais na versão 1, então:

1. Não edite apenas o `SCHEMA`; escreva uma migração de 1 para 2, em transação.
2. Faça uma cópia do banco **antes** de migrar. Hoje o backup acontece depois de `Db::open`.
3. Teste a migração com um banco versão 1 que tenha dados.

O app recusa bancos de versão mais nova que a dele.
