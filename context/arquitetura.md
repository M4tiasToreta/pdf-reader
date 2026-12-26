# Arquitetura

Tauri 2: uma janela WebView2 (TypeScript sem framework, Vite) conversa com um processo Rust por comandos `invoke`. O PDF.js desenha as páginas; o Rust cuida de arquivos e do SQLite.

```
src/start.ts    Escolhe entre leitor e widget pelo nome da janela
src/widget.ts   Widget da área de trabalho
src/main.ts     Alterna biblioteca/leitor, PDF movido ou alterado, arrastar e soltar, fechamento
src/library.ts  Biblioteca: capas, progresso, editar, remover
src/reader.ts   Leitor: desenho, navegação, zoom, busca, sumário, notas, teclado
src/pdf.ts      Abre PDFs no PDF.js; extrai título, autor e capa ao importar
src/text.ts     Funções puras, sem DOM: busca, páginas duplas, números impressos, fim de capítulo
src/api.ts      Única fronteira com o Rust, com tipos
src/ui.ts       h() cria elementos; toast, modal, senha

src-tauri/src/lib.rs  Comandos, pasta de dados, inicialização
src-tauri/src/widget.rs  Janela do widget e comunicação com o leitor
src-tauri/src/startup.rs Início com o Windows (chave Run do usuário)
src-tauri/src/db.rs   Esquema, consultas e testes do banco
```

## Fluxos

**Importar:** `import_book` calcula o SHA-256 e insere o livro. Se o hash já existe, só atualiza o caminho. Depois `describeBook` grava total de páginas, metadados e capa.

**Abrir:** `check_file` responde `ok`, `missing` ou `changed` (compara apenas o tamanho). `open_book` devolve o livro com páginas lidas, marcadores e notas. O PDF chega em pedaços por `read_range`, para livros grandes abrirem rápido.

**Desenhar (`#draw`):** cada chamada incrementa `#drawing`, e resultados de chamadas antigas são descartados. Os canvases ficam num cache pequeno, e a próxima página é preparada antes. A camada de texto e os links vêm depois da imagem e não podem impedir a página de aparecer.

**Salvar:** toda gravação feita durante a leitura passa pela fila `save()` de `api.ts`, uma por vez e em ordem. Sem a fila, uma posição antiga poderia sobrescrever a nova, pois os comandos rodam em várias threads.

**Fechar:** `onCloseRequested` chama `reader.flush()` e espera a fila, por até 3 segundos.

**Widget:** é o mesmo `.exe` com `--widget`, em outro processo. Consulta a biblioteca a cada 5 s e mostra até 3 livros (`widgetBooks` em `text.ts`). A janela pertence à da área de trabalho (`Progman`), para continuar visível com `Win+D`. Se o Explorer reiniciar, ela fica solta e `stay_on_desktop` a prende de novo em até 5 s. "Continue reading" executa o `.exe` com `--open <id>`; se o leitor já está aberto, `single-instance` repassa o pedido pelo evento `open-book`. O identificador do app muda em `run()` para o widget e para testes, para que um não seja confundido com o outro.

## Para acrescentar um comando

1. Função em `db.rs`, com teste.
2. Comando em `lib.rs` com `#[tauri::command(async)]`, para não travar a janela, e o nome em `generate_handler!`.
3. Entrada em `api.ts`. Se gravar durante a leitura, use `save()`.

Permissões de plugins e da janela ficam em `src-tauri/capabilities/default.json`; o que não está lá falha em tempo de execução.

## Convenções

- `#page` é a primeira página visível, contada a partir de 1. Em páginas duplas a capa fica sozinha e os pares são 2-3, 4-5.
- O número mostrado é o impresso no livro (`#label`); o salvo é sempre a posição no arquivo.
- `scroll` é uma fração da altura, de 0 a 1.
- `zoom` é texto: `fit-page`, `fit-width` ou um número como `1.5`.
- Depois de mudar leitura, chame `#updateChrome()`. Marcadores atualizam só a fita, as notas e o sumário.
- Lógica sem DOM vai em `text.ts`, onde é fácil de testar.
