# Fliperama 2600

Emulador de Atari 2600 que roda no navegador, feito para jogar no celular (e no PC).

**Jogar:** https://erereck.github.io/fliperama-2600/

As ROMs não vêm junto: abra os seus arquivos `.a26`, `.bin` ou `.zip` pelo botão "Abrir ROM". Eles ficam guardados só no navegador do seu aparelho.

## Instalar no celular

- **Android (Chrome):** menu ⋮ → *Instalar app* (ou *Adicionar à tela inicial*).
- **iPhone (Safari):** Compartilhar → *Adicionar à Tela de Início*.

Instalado, ele abre em tela cheia e funciona sem internet.

## O que tem

- CPU 6507 com todos os opcodes e tempo exato por ciclo; TIA com HMOVE, atrasos de registradores e som modelado porta a porta; RIOT.
- Cartuchos 2K, 4K, F8, F6, F4 (com Superchip), FA, F0, EF, E0, E7, FE, 3F, 3E, UA, CV, 0840, SB, DPC (Pitfall II) e Supercharger (AR, várias cargas).
- Controles de toque (direcional + tiro + chaves do console), gamepad remapeável, teclado e paddles (mouse, toque ou analógico).
- Save states (6 slots + automático, exportar/importar), rebobinar, acelerar, câmera lenta, avançar quadro.
- Filtros Nítido, Suave, CRT, CRT curvo e LCD; fósforo contra a piscada; paletas NTSC, PAL e SECAM.
- Captura de tela, gravação de vídeo, trapaças e depurador (registradores, RAM, disassembly, breakpoints).

## Desenvolvimento

Sem dependências, só Node.

```
node tools/gen-cpu.mjs     # gera src/cpu.js a partir da tabela de opcodes
node tools/gen-demo.mjs    # monta o cartucho de teste (tools/demo.asm)
node tools/build.mjs       # junta tudo em docs/index.html
node tools/serve.mjs       # serve docs/ em http://localhost:8026
node test/cpu-test.mjs     # testes da CPU
```
