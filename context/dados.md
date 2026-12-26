# Dados

Tudo fica em `%LOCALAPPDATA%\PdfReader\library.db` (SQLite).

| Tabela | Conteúdo |
|---|---|
| `books` | Hash, caminho, título, modo, tema, posição, zoom; a capa é um BLOB JPEG |
| `pages_read` | Uma linha por página lida |
| `bookmarks` | Uma linha por página marcada |
| `notes` | Uma nota por página; nota vazia é apagada |
| `underlines` | Uma linha por palavra sublinhada: posição no texto da página e a própria palavra |

- A posição do sublinhado vem do texto extraído pelo PDF.js (`pageText`). Se mudar, `locateWord` usa a palavra igual mais próxima. Mudar `pageText` ou `wordsIn` afeta sublinhados já salvos.
- A identidade do livro é o **SHA-256 do conteúdo**, não o caminho. Por isso mover ou renomear não perde o progresso.
- Um PDF salvo de novo muda de hash. O app pergunta e `accept_changed_file` troca o hash, mantendo o progresso.
- Remover um livro apaga os dados dele em cascata. O PDF fica intacto.
- Mudar o modo do livro também muda o tema: ficção usa sépia, acadêmico usa claro.

- `books.in_widget` marca os livros escolhidos para o widget. Se nenhum estiver marcado, ele mostra os 3 mais avançados entre os que estão em leitura.
- Os PDFs **não** são copiados: o banco guarda só o caminho.
- `widget.json`, na mesma pasta, guarda a posição do widget na tela.

## Segurança dos dados

- Journal padrão com `synchronous = FULL`. **Não troque para WAL sem pensar:** copiar só o `library.db` deixaria de ser um backup completo.
- A cada início, depois de `quick_check`, é criado o `library.backup.db`. É só uma geração: após reabrir o app, a cópia anterior já foi substituída.
- Se o banco não abre, nada é sobrescrito e cada comando devolve o erro para a tela.

## Mudar o esquema

A versão está em `PRAGMA user_version` (hoje 3) e é tratada em `Db::open`. Existem bibliotecas reais, então acrescente um passo à lista `MIGRATIONS`:

1. Não edite `SCHEMA` nem migrações já publicadas; escreva uma nova, em transação.
2. `Db::open` já copia o banco antes de migrar, em `library.v<versão antiga>.db`.
3. Teste a migração com um banco antigo que tenha dados.

O app recusa bancos de versão mais nova que a dele.
