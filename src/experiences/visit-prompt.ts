// The visit route prompt (`experiences visit prompt`, and the MCP prompt visit-route-prompt): the text a person gives to
// their own AI so that it answers with a visit draft (breakrocks.visit-draft/1) that `experiences visit build` turns
// into a visit experience whose stages are points of interest of the map. In English or French. Offline: the CLI
// calls no AI and sends nothing; the AI is the person's own, and so is its cost.
import { DRAFT_FORMAT } from './visit-draft.js';

export const VISIT_PROMPT_LANGUAGES = ['en', 'fr'] as const;
export type VisitPromptLanguage = (typeof VISIT_PROMPT_LANGUAGES)[number];
export type VisitPromptInput = { request: string; area?: string; bounds?: string; days?: number; stages?: number; language: VisitPromptLanguage };

/** The example draft of the prompt: a short walk in Lisbon, its texts in the language of the prompt and in English. */
function example(language: VisitPromptLanguage): string {
  const fr = language === 'fr';
  const text = (en: string, other: string) => (fr ? { fr: other, en } : { en });
  return JSON.stringify({
    format: DRAFT_FORMAT, name: 'alfama-viewpoints', language, bounds: '38.70,-9.15,38.73,-9.12', days: 1, order: 'SUGGESTED',
    title: text('Alfama from above', "L'Alfama vue d'en haut"),
    instruction: text('A two-hour walk up the hill of the castle, from viewpoint to viewpoint. Steep lanes and stairs: good shoes.', 'Deux heures de marche sur la colline du château, de belvédère en belvédère. Ruelles en pente et escaliers : de bonnes chaussures.'),
    warnings: ['PHYSICAL_EFFORT'],
    stages: [
      { name: 'Sé de Lisboa', note: text('Look for the rose window above the door.', 'Cherchez la rosace au-dessus du portail.') },
      { name: 'Miradouro de Santa Luzia', note: text('Tiled panels and the river below.', 'Des azulejos et le fleuve en contrebas.') },
      { name: 'Castelo de São Jorge', note: text('Walk the ramparts for the widest view.', 'Faites le tour des remparts pour la plus large vue.') },
      { name: 'Miradouro da Graça', optional: true },
    ],
  }, null, 2);
}

const EN = (i: VisitPromptInput) => [
  '# Task',
  '',
  'Plan a visit route for break.rocks, a social network, as one JSON document: a visit draft. The break.rocks command-line client then finds each stage on the map of the platform and makes it a visit experience of the person, private until they publish it.',
  '',
  `Request: ${i.request.trim()}`,
  `Area: ${i.area?.trim() || '(the one the request names)'}${i.bounds ? ` (box south,west,north,east: ${i.bounds.trim()})` : ''}`,
  ...(i.days ? [`Days: ${i.days}`] : []),
  ...(i.stages ? [`Stages: about ${i.stages}`] : []),
  '',
  '# Answer',
  '',
  'Answer with the JSON document only: no Markdown fence, no comment, no text before or after it.',
  '',
  '# The visit draft',
  '',
  `- "format": "${DRAFT_FORMAT}" (required).`,
  '- "name" (optional): the address of the experience, lowercase letters, digits and "-", a letter first, 2 to 50 characters.',
  '- "language" (optional): the language of the texts besides English ("fr", "es", "ja"…).',
  '- "bounds" (optional): the box of the area, "south,west,north,east" in degrees; every stage lies inside it.',
  '- "days" (required): 1 to 30.',
  '- "order" (optional): "SUGGESTED" (the default: any order, yours suggested), "FREE" or "STRICT".',
  '- "title" (required, 100 characters at most) and "instruction" (required, 500 characters at most): { "en": "…" } and the other language when there is one.',
  '- "warnings" (optional): "PHYSICAL_EFFORT" (4 hours or more a day on foot, a steep climb, a bicycle), "RISKY_PLACE" (a cliff, a peak, a quarry, a busy road to cross).',
  '- "stages" (required): 1 to 30 stages, in the order you suggest, each { "name", "wikidata"?, "note"?, "optional"?, "radiusMetres"? }: "name" the name of the place as a map writes it (its usual local name, "Musée du Louvre", "Torre de Belém"); "wikidata" its Wikidata item ("Q19675") only when you are sure of it; "note" 200 characters at most a language; "optional" true for a stage that can be skipped; "radiusMetres" 20 to 300 for a large place (50 by default).',
  '',
  '# Rules',
  '',
  '1. Real points of interest only: monuments, museums, churches, parks, viewpoints, squares, markets. Never a place you are unsure exists, never a street address, a district or a whole city, never a private home.',
  '2. Write the name of each place exactly as a map writes it, in its local language. The client searches it on the map; a name it cannot match is listed for the person to choose, never guessed.',
  '3. Your own words: write the texts yourself, never copied from a guide, a website or a review.',
  '4. No opening hours, no prices, no booking, no promise that a place is open, free or accessible: places change. Say instead, once, in the instruction, to check before going.',
  '5. No link, no e-mail, no phone number, no @mention, no address in the texts.',
  '6. Nothing dangerous, nothing illegal, no trespassing; declare the warnings honestly.',
  '7. A sensible pace: about 4 to 6 stages a day, close to each other on foot, the busiest places early in the day; a stage an AI cannot place well is better left out.',
  `8. Texts in English ("en")${i.language === 'fr' ? ' and in French ("fr"), French first' : ''}, or in the language of the request and English.`,
  '',
  '# Example (its form, not its content)',
  '',
  example('en'),
  '',
  '# Then',
  '',
  'The person saves your answer as draft.json and runs `breakrocks experiences visit build draft.json` (a dry run: nothing is created), then with `--yes` to create the visit experience, private. When a stage is ambiguous, the client lists the places of the map: the person (or you, when asked) copies the "placeId" of the right one into that stage, and runs it again.',
  '',
  '# Now',
  '',
  'Write the visit draft, nothing else.',
].join('\n');

const FR = (i: VisitPromptInput) => [
  '# Tâche',
  '',
  "Préparez un parcours de visite pour break.rocks, un réseau social, sous la forme d'un seul document JSON : un brouillon de visite. Le client en ligne de commande de break.rocks cherche ensuite chaque étape sur la carte de la plateforme et en fait une expérience de visite de la personne, privée jusqu'à ce qu'elle la publie.",
  '',
  `Demande : ${i.request.trim()}`,
  `Zone : ${i.area?.trim() || '(celle que nomme la demande)'}${i.bounds ? ` (cadre sud,ouest,nord,est : ${i.bounds.trim()})` : ''}`,
  ...(i.days ? [`Jours : ${i.days}`] : []),
  ...(i.stages ? [`Étapes : environ ${i.stages}`] : []),
  '',
  '# Réponse',
  '',
  'Répondez uniquement par le document JSON : ni bloc Markdown, ni commentaire, ni texte avant ou après.',
  '',
  '# Le brouillon de visite',
  '',
  `- "format" : "${DRAFT_FORMAT}" (obligatoire).`,
  '- "name" (facultatif) : l\'adresse de l\'expérience, lettres minuscules, chiffres et « - », une lettre en premier, de 2 à 50 caractères.',
  '- "language" (facultatif) : la langue des textes en plus de l\'anglais ("fr", "es", "ja"…).',
  '- "bounds" (facultatif) : le cadre de la zone, "sud,ouest,nord,est" en degrés ; toutes les étapes sont à l\'intérieur.',
  '- "days" (obligatoire) : de 1 à 30.',
  '- "order" (facultatif) : "SUGGESTED" (par défaut : ordre libre, le vôtre suggéré), "FREE" ou "STRICT".',
  '- "title" (obligatoire, 100 caractères au plus) et "instruction" (obligatoire, 500 caractères au plus) : { "fr": "…", "en": "…" }.',
  '- "warnings" (facultatif) : "PHYSICAL_EFFORT" (4 heures de marche par jour ou plus, une forte montée, le vélo), "RISKY_PLACE" (une falaise, un sommet, une carrière, une route passante à traverser).',
  '- "stages" (obligatoire) : de 1 à 30 étapes, dans l\'ordre que vous suggérez, chacune { "name", "wikidata"?, "note"?, "optional"?, "radiusMetres"? } : "name" le nom du lieu tel qu\'une carte l\'écrit (son nom local habituel, « Musée du Louvre », « Torre de Belém ») ; "wikidata" son élément Wikidata ("Q19675"), seulement si vous en êtes sûr ; "note" 200 caractères au plus par langue ; "optional" true pour une étape que l\'on peut sauter ; "radiusMetres" de 20 à 300 pour un grand lieu (50 par défaut).',
  '',
  '# Règles',
  '',
  "1. Uniquement de vrais lieux d'intérêt : monuments, musées, églises, parcs, belvédères, places, marchés. Jamais un lieu dont vous doutez, jamais une adresse postale, un quartier ou une ville entière, jamais un domicile.",
  "2. Écrivez le nom de chaque lieu exactement comme une carte l'écrit, dans sa langue locale. Le client le cherche sur la carte ; un nom qu'il ne peut pas rapprocher est proposé au choix de la personne, jamais deviné.",
  "3. Vos propres mots : écrivez les textes vous-même, jamais copiés d'un guide, d'un site ou d'un avis.",
  "4. Ni horaires, ni prix, ni réservation, ni promesse qu'un lieu est ouvert, gratuit ou accessible : les lieux changent. Dites plutôt, une fois, dans l'instruction, de vérifier avant d'y aller.",
  '5. Ni lien, ni e-mail, ni numéro de téléphone, ni @mention, ni adresse dans les textes.',
  '6. Rien de dangereux, rien d\'illégal, aucune intrusion ; déclarez honnêtement les avertissements.',
  "7. Un rythme raisonnable : environ 4 à 6 étapes par jour, proches à pied, les lieux les plus fréquentés tôt dans la journée ; mieux vaut omettre une étape que l'on situe mal.",
  '8. Textes en français ("fr") et en anglais ("en"), le français d\'abord.',
  '',
  '# Exemple (sa forme, pas son contenu)',
  '',
  example('fr'),
  '',
  '# Ensuite',
  '',
  "La personne enregistre votre réponse dans draft.json et lance `breakrocks experiences visit build draft.json` (un essai : rien n'est créé), puis avec `--yes` pour créer l'expérience de visite, privée. Quand une étape est ambiguë, le client liste les lieux de la carte : la personne (ou vous, si elle le demande) recopie le \"placeId\" du bon lieu dans cette étape et relance.",
  '',
  '# À vous',
  '',
  'Écrivez le brouillon de visite, rien d\'autre.',
].join('\n');

/** The prompt, in [input.language]. */
export const visitRoutePrompt = (input: VisitPromptInput): string => (input.language === 'fr' ? FR(input) : EN(input));
