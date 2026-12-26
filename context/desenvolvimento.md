# Desenvolvimento

Requisitos: Node 24+, Rust (MSVC) e Visual Studio com C++ para desktop.

```sh
npm install
npm run app         # desenvolvimento; usa a biblioteca real se PDF_READER_DATA_DIR não estiver definida
npm test            # testes de text.ts
npm run build       # tipos e interface
npm run app:build   # gera src-tauri/target/release/pdf-reader.exe
cd src-tauri && cargo test --release --features tauri/custom-protocol
```

Com essas opções, o `cargo test` aproveita o que o `app:build` já compilou. A primeira compilação leva alguns minutos.

## Testar o app de verdade

Testes unitários não cobrem a interface. Depois de compilar:

```sh
node context/dirigir-app.mjs livro.pdf captura.png
```

O script abre o `.exe` com dados temporários, adiciona e abre o livro, tira uma captura e fecha a janela. Amplie-o para exercitar o que você mudou, e **olhe a captura**.

## Armadilhas já encontradas

- **`dist/` precisa existir** antes de compilar o Rust: `generate_context!` falha sem ela. Rode `npm run build`.
- **`.exe` em uso:** o widget é um segundo processo do mesmo `.exe` e também o prende. O Windows não deixa sobrescrever um app aberto. Compile com outro `CARGO_TARGET_DIR`. O arquivo em uso pode ser renomeado para dar lugar ao novo.
- **`cssTarget` em `vite.config.ts`:** sem ele, o Vite reescreve `light-dark()` e o tema claro fica com a barra escura.
- **`keyof typeof this.#campo`:** o TypeScript aceita, mas o Vite 8 não. Use um tipo com nome.
- **PDF.js 6:** `convertToViewportRectangle` não existe mais. Confira a API em `node_modules/pdfjs-dist/types`, não de memória.
- **`public/pdfjs/`** é gerada por `scripts/copy-pdfjs-assets.mjs`. Sem ela, faltam fontes e decodificadores de imagens de livros escaneados.
- **Diálogo nativo bloqueante no `setup` do Tauri** pode travar o app. Por isso o erro do banco aparece na janela.
- **CSP** em `tauri.conf.json` bloqueia recursos externos. Um recurso novo pode falhar só no app compilado.
- **Fechar o app por script:** não use `CloseMainWindow` nem `taskkill` com o app minimizado. O Windows pode entregar o pedido a uma janela auxiliar do Tauri, e o app fica sem conseguir fechar. Envie `WM_CLOSE` só à janela de classe `Tauri Window`.
- **`cargo` não encontrado:** acrescente `%USERPROFILE%\.cargo\bin` ao `PATH`.

## Git

Repositório `M4tiasToreta/pdf-reader`, branch `main`. O e-mail configurado neste repositório é o endereço no-reply do GitHub; mantenha assim. Faça commit e push só quando for pedido.
