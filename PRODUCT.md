# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
The owner and their friends and family, Portuguese speakers who want to learn to recognise the 193 UN member flags bit by bit. They study on a phone or a computer, about equally, and type country names on whichever keyboard they have. A daily goal marks the visit. After it, the person can keep studying for as long as they want.

## Product Purpose
A spaced-repetition trainer for world flags. Each person signs in (or studies as a guest) and works through the flags in a progressive order: famous, distinct flags first, then flags that look like ones already learned. Success means someone comes back daily and steadily turns new flags into recognised ones, without the app feeling like homework.

## Positioning
The order and the feedback are the product. Flags are introduced from most-likely-known to least-likely-known, in visual families, so look-alike pairs (Chad and Romania, Indonesia and Monaco) arrive only once anchors exist. Wrong answers show the two flags side by side with the trait that tells them apart. Identical pairs accept either answer.

## Operating Context
- Study is one continuous stream with no rounds and no end screen in the daily flow: new flags are guessed by typing first and introduced only when the person doesn't know them. Reviews, multiple choice, and typed recall are mixed in. The daily goal is a counter, not a stop.
- Settings live on a quiet page, off the main navigation. Resetting progress is a second step on that page and requires typing ZERAR.
- A 12-flag typed placement test skips stages the person already knows.
- An atlas lists all 193 flags and the visual families.
- Typing accepts answers without accents and accepts aliases such as Holanda.

## Capabilities and Constraints
- Built as a Lakebed capsule: a Preact client styled with Tailwind, typed server mutations, guest sessions with optional Google sign-in, and no npm dependencies or CSS files.
- Flag images come from flagcdn.
- Interface language is Brazilian Portuguese.
- The free tier allows 1,000 mutations a day for the whole app.

## Brand Commitments
Name: Bandeiras. The owner said nothing about the current look must be kept.

## Evidence on Hand
- The catalogue of 193 flags with names, aliases, regions, six stages, 38 visual families, and distinguishing traits, in `shared/catalog.ts`.
- There are no testimonials or usage figures, and none should be invented.

## Product Principles
- Typing is the default way to answer. Clicking "I know / I don't know" is not an answer.
- Never interrupt a flow that is going well: no round walls and no mandatory screens.
- Keep text minimal: the flag is the content and the interface stays out of its way.
- Responses must feel instant. Saving happens in the background.
