# Estado em 26/12/2026

Funciona: biblioteca, retomada da leitura, páginas lidas, marcadores, notas, sublinhado, sumário com marcas, busca, referências com retorno, páginas duplas, três temas, modo ficção, tela cheia, widget, PDFs com senha e PDFs movidos.

## Nunca testado no app real

- Livros grandes, com centenas de MB ou milhares de páginas
- Seleção e cópia de texto com o mouse
- Virar página com a roda do mouse
- Links externos
- A janela de escolha de arquivos; arrastar e soltar só foi simulado por evento
- O aviso de PDF alterado na interface (o lado do banco tem teste)
- `Win+D` com o widget preso à área de trabalho, conferido na tela (só a ligação entre as janelas foi testada)
- Reinício real do Explorer e do Windows com o widget aberto
- Telas com escala diferente de 100% e troca de monitor

## Limitações conhecidas

- Livros escaneados não têm busca nem sublinhado; faltaria OCR.
- A busca mostra no máximo 500 resultados.
- Sem sumário no PDF, a aba Contents fica vazia. Foi oferecido listar ali as páginas marcadas; aguarda resposta.
- `check_file` compara só o tamanho, então uma alteração que mantenha o tamanho passa despercebida.
- Só um backup, sem histórico.
- O widget fica atrás das janelas abertas.

## Oferecido e ainda sem resposta

- Licença MIT: hoje o repositório não tem licença. **Não adicione sem confirmação.**
- Publicar o `.exe` como release. Não é assinado, então o Windows pode exibir um aviso.
