# ⚔️ Site Cavaleiro

Landing page imersiva com dois efeitos visuais interativos: uma **revelação líquida em WebGL** e um **hero em parallax de 5 camadas**. Feita com [Astro](https://astro.build) e TypeScript, sem bibliotecas de animação externas.

## 🎬 Demonstração

![Demonstração do Site Cavaleiro](docs/demo.gif)

[▶️ Ver em MP4 (melhor qualidade)](docs/demo.mp4)

## ✨ Destaques

### Dobra 1 — Liquid Reveal (WebGL)
- Ao passar o mouse sobre a foto de um homem, uma "gota" líquida revela ele vestido de cavaleiro, com as duas imagens alinhadas (elmo, viseira, gorjal e ombreiras).
- Shader próprio (GLSL) com ruído, bordas suaves, rastro com amortecimento e refração.
- Cursor customizado em forma de espada com anel que acompanha o mouse (ativo só em dispositivos com mouse).
- Fallback via `<noscript>` e respeito a `prefers-reduced-motion`.

### Dobra 2 — Parallax em 5 camadas
- Céu, montanhas, floresta, árvores e cavaleiro em profundidades diferentes, reagindo ao movimento.
- Atmosfera entre as camadas: sol, névoa e partículas de poeira em `<canvas>`, para dar sensação de distância.
- Vinheta final para acabamento cinematográfico.

## 🛠️ Tecnologias

- [Astro](https://astro.build) 7
- TypeScript
- WebGL (GLSL shaders)
- HTML + CSS puro

## 🚀 Como rodar

Requer **Node.js 22.12 ou superior**.

```sh
git clone <url-do-repositorio>
cd faithful-fusion
npm install
npm run dev
```

O site abre em `http://localhost:4321`.

| Comando           | O que faz                                  |
| :---------------- | :----------------------------------------- |
| `npm run dev`     | Servidor de desenvolvimento                |
| `npm run build`   | Gera o site estático em `./dist/`          |
| `npm run preview` | Visualiza o build localmente               |

## 📁 Estrutura

```text
src/
├── components/
│   ├── LiquidRevealHero.astro   # Dobra 1: canvas WebGL + controles
│   ├── LiquidCursor.astro       # Cursor de espada
│   └── ParallaxHero.astro       # Dobra 2: parallax em camadas
├── utils/
│   └── LiquidReveal.ts          # Motor WebGL do efeito líquido
├── layouts/Layout.astro
└── pages/index.astro
public/imagens/                  # Imagens usadas pelo site
imagens/                         # Originais e versões antigas das camadas
```

## 🎨 Personalização

O componente `LiquidRevealHero` aceita as props `imageA`, `imageB` e `alignB` para trocar as imagens e recalibrar o alinhamento entre elas. As profundidades do parallax ficam na lista `layers` em `ParallaxHero.astro`.

## 📄 Licença

Defina a licença do projeto aqui (ex.: MIT).
