# Decisões

| Decisão | Motivo |
|---|---|
| Tauri com Rust | Escolha da pessoa, para experimentar Rust. Python e C# foram considerados. |
| PDF.js para desenhar | Já traz seleção de texto, links e sumário. O Rust fica com arquivos e dados. |
| TypeScript sem framework | São duas telas; `h()` basta. |
| SQLite com colunas normais | O pedido inicial era salvar em "blobs". Foi combinado usar BLOB só nas capas, para poder pesquisar e consertar o resto. |
| Página lida após 5 s | Folhear não deve contar. Só conta com a janela em foco. Constante `READ_AFTER_MS`. |
| Desmarcar à mão desliga a marcação automática | Senão a página voltaria a ser marcada enquanto está aberta. Volta ao mudar de página. |
| Número impresso vence a posição no arquivo | É o que citações e índices usam. |
| Busca ignora acentos e quebras de linha | Há livros em português. Palavra hifenizada no fim da linha é reunida, então `bem-estar` quebrado no hífen vira `bemestar`. |
| Sublinhar com o botão direito | Pedido da pessoa. Começar sobre palavra sublinhada apaga; em outra, sublinha. Por isso o menu de contexto é desativado no leitor. |
| Marcas no sumário | ✓ quando tudo foi lido, `4/8` quando parte foi, fita quando há marcador. O capítulo inclui as seções. |
| Modo ficção esconde a barra | Ela aparece com o ponteiro no topo da janela. |
