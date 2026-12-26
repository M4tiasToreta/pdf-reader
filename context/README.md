# Contexto para a próxima IA

Leitor de PDF para Windows que lembra quais páginas foram lidas e onde a leitura parou. Uso pessoal, principalmente livros acadêmicos e às vezes ficção. O repositório no GitHub é **público**.

Leia este arquivo primeiro e os outros conforme a tarefa:

| Arquivo | Quando ler |
|---|---|
| [arquitetura.md](arquitetura.md) | Antes de mexer no código |
| [dados.md](dados.md) | Antes de mexer no banco ou no que é salvo |
| [decisoes.md](decisoes.md) | Antes de trocar uma tecnologia ou um comportamento |
| [desenvolvimento.md](desenvolvimento.md) | Para compilar, testar e evitar armadilhas conhecidas |
| [estado.md](estado.md) | Para saber o que falta e o que nunca foi testado |
| [dirigir-app.mjs](dirigir-app.mjs) | Para abrir o app real por script e tirar capturas |

O código é a fonte da verdade. Se algo aqui divergir dele, corrija aqui.

## Regras que não podem ser quebradas

1. **Nunca perder progresso de leitura.** É a razão de o app existir.
2. **Nunca modificar os PDFs.** O app só os lê.
3. **Nunca testar na biblioteca real** (`%LOCALAPPDATA%\PdfReader`). Defina `PDF_READER_DATA_DIR` com uma pasta temporária.
4. **Não publicar dados pessoais:** nada de e-mail, caminhos com nome de usuário, nem títulos ou capturas dos livros da pessoa. Use livros de demonstração.
5. **O app pode estar aberto.** Não encerre à força: uma nota recém-digitada pode se perder. Peça para fechar, ou feche a janela normalmente se isso foi pedido.

## Sobre quem usa

Escreve em português e em inglês; responda no idioma da mensagem. Escolheu Rust para experimentar a linguagem, então vale explicar o que for novo em Rust. A interface, o código e o README principal estão em inglês.
