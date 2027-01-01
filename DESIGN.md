---
version: alpha
name: Elanous
description: A quiet work tool. Many hours a day, many windows; the work is loud, the interface is not.
colors:
  primary: "#1D2751"
  on-primary: "#F2F1EE"
  accent: "#E95047"
  link: "#3556B8"
  background: "#FBFBFD"
  surface: "#FFFFFF"
  surface-muted: "#F1F3F8"
  text: "#1D2751"
  text-muted: "#5C6585"
  border: "#E3E6EE"
typography:
  heading:    { fontFamily: Pretendard Variable, fontSize: 20px, fontWeight: 600, lineHeight: 28px }
  title:      { fontFamily: Pretendard Variable, fontSize: 16px, fontWeight: 600, lineHeight: 24px }
  body:       { fontFamily: Pretendard Variable, fontSize: 14px, fontWeight: 400, lineHeight: 22px }
  control:    { fontFamily: Pretendard Variable, fontSize: 13px, fontWeight: 500, lineHeight: 20px }
  caption:    { fontFamily: Pretendard Variable, fontSize: 12px, fontWeight: 400, lineHeight: 18px }
  micro:      { fontFamily: Pretendard Variable, fontSize: 11px, fontWeight: 500, lineHeight: 16px }
rounded:
  sm: 6px
  md: 8px
  lg: 10px
  full: 999px
spacing:
  xs: 4px
  sm: 8px
  md: 12px
  lg: 16px
  xl: 24px
components:
  button-primary:   { backgroundColor: "{colors.primary}", textColor: "{colors.on-primary}", typography: "{typography.control}", rounded: "{rounded.md}", height: 32px }
  button-secondary: { backgroundColor: "{colors.surface}", textColor: "{colors.text}", typography: "{typography.control}", rounded: "{rounded.md}", height: 32px }
  input:            { backgroundColor: "{colors.surface}", textColor: "{colors.text}", typography: "{typography.body}", rounded: "{rounded.md}", height: 32px }
  card:             { backgroundColor: "{colors.surface}", rounded: "{rounded.lg}", padding: 16px }
---

# Design

## Overview

Elanous is a desktop work tool, not a marketing page. Density is that of a desktop application: 14 px text, 32 px controls, one line where one
line is enough. The app's own colours stay few so that the person's work (a terminal, a drawing, an answer) is what stands out.

## Colors

Deepsea navy carries text and the one main action of a screen. Icarus red is a signal (something waits for the person), never decoration. Greys
separate; a border or a grey surface, not both.

## Typography

Pretendard Variable for Korean, Latin and digits alike. JetBrains Mono for terminals and code. The working sizes are 11 · 12 · 13 · 14 · 16 · 18 · 20 · 24
(`apps/pwa/src/app/globals.css`); 11 px is the smallest text there is, 20 px the largest title of a working screen. Two weights on one screen: 400 and
600 (500 on controls). No size in square brackets in a component.

## Layout

A 4 px grid: 4 · 8 · 12 · 16 · 24. 8 between things that belong together, 16 between groups, 24 between sections. A row above the work must earn its height.

## Shapes

Controls 8 px, cards 10 px, chips and round buttons full. A card never stands inside a card.

## Components

- One primary button per screen; the others are secondary or quiet. A thing that acts looks like a button, a thing that goes somewhere like a link.
- A label stands above its field, the error under it, in words. Placeholder text is an example, never the label.
- A choice of two or three is a group of pressed buttons; a yes/no is a checkbox with its sentence.
- Controls without a class get these looks from the base layer, so plain HTML is already right.

## Icons

One set of line icons (lucide, 1.75 px stroke, 18 px in the left rail, 16 px elsewhere). Emoji are for what people write, not for menus.

## Words

The words of a screen are part of its look. This part follows the way Toss writes for people, in our own sentences.

- One screen, one thing to do. Its title says that thing in the person's words, not the name of a part of the program.
- Korean first: short sentences in 해요체/합니다체 as the screen already speaks, one style on one screen. A Korean person meets no English sentence.
- An error says what to do next, then has one button. The raw text of the program waits behind «자세히».
- A button says what happens when it is pressed («폴더 열기»), never «확인» alone where something else is meant.
- Numbers people came for stand larger than their label; the label is 12 px and quiet.

## Phone

Only on the phone and in the narrow view (under 640 px), never on the desktop: body 16 px, the title of a screen 22 px, rows at least 48 px high, the one main
button across the full width at the bottom. The colours, the font and the shapes stay the same.

## Do's and Don'ts

- Do show the person's things first (documents, conversations), then the ways to make a new one.
- Do write the screen in the person's language, all of it.
- Don't show a feature that is not there yet, and no tool of our own development on a customer's screen.
- Don't make text larger to make it important: use weight, order and space.

## Sources

The form of this file is Google's DESIGN.md specification (google-labs-code/design.md, Apache-2.0). Sizes were compared with Material 3's type scale
(material-web tokens, Apache-2.0), the public typography page of Toss's TDS Mobile, and two descriptions made by others, not by the companies: Toss at
getdesign.kr (CaesiumY/ko-design-md, CC BY 4.0) and Meta in VoltAgent/awesome-design-md (MIT). Ideas were taken, no text, colour or asset.

## Craft rulebooks

- anti-ai-slop
- accessibility-baseline
- animation-discipline
- color
- form-validation
- laws-of-ux
- rtl-and-bidi
- state-coverage
- typography
- typography-hierarchy
- typography-hierarchy-editorial
