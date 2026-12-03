# hearqa-karaoke

Karaokê do HearQA: **a TV é o palco, cada telefone da sala é um controle.**
Um `src/` só gera três alvos — widget Samsung Tizen (`.wgt`), web/PWA e
Android TV.

MIT. Roda **local**, contra o motor (`hearqa-ai`) e o relay
(`hearqa-asr-cf`). Não há deploy nem produção.

```bash
npm install
npm run dev
npm run test:unit      # 64 testes
npm run typecheck
npm run build          # roda os gates + gera o pacote Tizen
```

## Antes de mexer: quatro coisas que este projeto espera

Não são preferências de estilo. Cada uma existe porque a sua ausência já
causou um defeito aqui.

### 1. Não acrescente dependência sem precisar — e nunca pegue a mais nova

Este projeto é instalado e testado em ambientes **offline**, que servem de
espelhos internos do npm. Esses espelhos costumam não ter versão publicada há
menos de ~2 semanas, e **com lockfile uma versão ausente derruba o `npm ci`
inteiro**: nada instala, nada roda.

Escolha versão com **mais de 45 dias**, e confira com
`node scripts/check-offline-deps.mjs` (roda sem rede, e já faz parte do
`npm run test:unit`).

⚠️ **Toda dependência direta é fixada em versão EXATA, sem `^` nem `~`.** O
lockfile já torna o `npm ci` determinístico; o que o range muda é o dia em que
alguém resolve de novo — `npm install <outro-pacote>` sobe dentro do `^` e
pode trazer versão recente demais, desfazendo em silêncio uma escolha medida.
Um teste falha se um `^` voltar.

Vale o dobro aqui: a TV é um alvo com runtime antigo, e dependência nova
costuma trazer sintaxe que o navegador da Tizen não entende.

### 2. O karaokê NÃO é alvo de handoff — é decisão de produto

Convidado entra numa festa **por código**, de dentro do app, não abrindo
este app. O motor registra isso num teste com esse nome
(`test_karaoke_is_NOT_a_handoff_target`), e "completar" a lista de alvos de
`open_app` quebra a decisão.

### 3. O primitivo é a letra sincronizada, não o vídeo

Medido: a sincronia é dominada pelo **relógio de posição** e pela escolha da
versão da gravação, não pela precisão da letra. E o tempo da letra pertence a
uma GRAVAÇÃO, não a uma música — a duração que o LRCLIB informa não é
confiável.

Antes de "melhorar a letra", confirme em qual das duas pontas está o erro.

### 4. Paridade de i18n, e a plataforma tem gate próprio

```bash
node scripts/check-i18n.mjs        # chaves iguais em todas as locales
node scripts/check-platform.mjs    # o que pode rodar em cada alvo
node scripts/check-oauth-scheme.mjs
```

Os três rodam no `npm run build`. O de plataforma existe porque código que
funciona na web pode não existir na TV.

## Onde as coisas estão

| o que | onde |
|---|---|
| as telas (palco e controle) | `src/screens/` |
| a sala e o protocolo com o relay | `src/lib/` |
| empacotar para a TV | `scripts/stage-tizen.mjs` |

## Convenções

- Comentário explica **por quê**, não o quê — e cita a medição quando existe.
- Mensagem de commit em inglês, uma linha imperativa curta.
