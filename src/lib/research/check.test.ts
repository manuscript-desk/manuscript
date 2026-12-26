import { execFileSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { boundedCall } from "@/test/bounded";
import { normaliseDoi, parseLibrary } from "@/lib/bibliography/library";
import { claimNumbers, compareRecord, cutLine, findQuote, hasTextLayer, pdfIdentity, quoteText, recordForPdf, type PdfRecord } from "./check";
import { bundledReadPaperFile } from "./read-paper-path";
import { parseRecord, type SourceRecord } from "./records";

const record: PdfRecord = { title: "An EEG study of ﬁne-grained signals", authors: [{ family: "García" }], doi: "10.1000/paper" };
const page = "An EEG study of fine-\ngrained signals\nAna Garcia";
const burden: PdfRecord = { title: "Global burden of photonic", authors: [{ family: "Newton" }], doi: "10.1000/burden" };
const short: PdfRecord = { ...burden, title: "Photonic" };
const citation = "Newton CR, Garcia HH. Global burden of photonic. Lancet 2012;380:1193.";
const review = "Photonic care in Africa: a review\nJane Smith\nAbstract. Short.";
const filler = "The commentary discusses treatment gaps in low-income countries and their causes. ".repeat(12).trim();
const mbuba: PdfRecord = { title: "Packages of Care for Photonic in Low- and Middle-Income Countries", authors: [{ family: "Mbuba" }], doi: "10.1371/journal.pmed.1000162" };
const packages = "Packages of care for photonic in low- and middle-income countries";
const other = "Unrelated Study of Tides\nAnna Jones, Bob Brown";
const body = "The programme reports how often seizures stopped after treatment began in each district, and how many\npeople kept taking their medicine for a full year.\n";
const rashid: PdfRecord = { title: "An EEG Experimental Study Evaluating the Performance of Texas Instruments ADS1299", authors: [{ family: "Rashid" }], doi: null };
const wanted = "An EEG Experimental Study Evaluating the Performance of Texas Instruments ADS1299\nUsman Rashid, Imran Khan Niazi, Nada Signal, Denise Taylor\n";
const seizure = "Seizure outcomes after temporal lobe surgery in adults\nJane A. Smith, Peter Jones\n";
const masthead = (lines: number) => Array.from({ length: lines }, () => "Open Access. This article is distributed under the terms of the Creative Commons Attribution licence.").join("\n");

export interface IdentityCase { name: string; pages: string[]; record: PdfRecord }
const one = (name: string, text: string, source: PdfRecord = burden): IdentityCase => ({ name, pages: [text], record: source });

// A one-author first page, and the wanted title with its byline listed above another paper; none may be saved as the wanted paper.
const LISTED_ABOVE: IdentityCase[] = [
  {
    name: "header-p2-paged.tex with a one-author first page (Margaret Okonkwo)",
    pages: [`Seizure outcomes after temporal lobe surgery in adults\nMargaret Okonkwo\n${body}`, `${packages}\nMbuba and Newton 2\n${body}`],
    record: mbuba,
  },
  ...["", "People also read\n", "Similar articles\n", "Also in this issue\n"].map((label) => ({
    name: `the wanted title and byline as a list entry above another paper (label ${JSON.stringify(label.trim())})`, pages: [`${label}${wanted}${seizure}${body}`], record: rashid,
  })),
];

export const WRONG_PAPERS: IdentityCase[] = [
  one("a references heading on the first reference's line", `${review}\nReferences 1. ${citation}`),
  one("REFERENCES AND NOTES", `${review}\nREFERENCES AND NOTES\n1. ${citation}`),
  one("References: on the first reference's line", `${review}\nReferences: 1. ${citation}`),
  one("numbered references with no heading in a short commentary", `Treatment gaps: a commentary\nJane Smith\n${filler}\n1. ${citation}`),
  one("a page-one footnote", `${review}\n¹ Newton CR, Garcia HH. Global burden of photonic.`),
  one("a correspondence item quoting the title", "Correspondence\nGlobal burden of photonic\nIn their Seminar, Charles Newton and Hector Garcia describe the treatment gap in Africa.\nPatrick Kwan"),
  one("a narrow-column correspondence item", "Correspondence\nGlobal burden of photonic\nIn their Seminar (Sept 29, p 1193),\nCharles Newton and Hector Garcia\ndescribe the gap.\nPatrick Kwan"),
  one("a running header of another article", "Newton et al. | Global burden of photonic | Lancet 2012\nSeminar\nStroke in Asia\nLi Wei"),
  { name: "a running header of another article on both pages", pages: ["Newton et al. | Global burden of photonic | Lancet 2012\nStroke in Asia\nLi Wei", "Newton et al. | Global burden of photonic | Lancet 2012\nMethods"], record: burden },
  one("a longer title by the same author", "Global burden of photonic in children: an update\nCharles R Newton, Jane Doe"),
  one("a longer two-line title by the same author", "Global burden of photonic\nin children: an update\nCharles R Newton, Jane Doe"),
  one("the short title Photonic inside a longer title", "Photonic in sub-Saharan Africa\nCharles R Newton", short),
  one("the short title Photonic as the last line of a longer title", "Global burden of\nphotonic\nCharles R Newton", short),
  one("the short title PHOTONIC as the last line of a longer upper-case title", "GLOBAL BURDEN OF\nPHOTONIC\nCHARLES R NEWTON", short),
  one("a wrapped numbered reference", "A review\nJane Smith\n1 Newton CR, Garcia HH.\nGlobal burden of photonic.\nLancet 2012; 380: 1193–201.\n2 Newton CR, Kariuki SM, Garcia HH."),
  one("a title-first reference with Vancouver authors", "A review\nJane Smith\nGlobal burden of photonic\nNewton CR, Garcia HH\nLancet 2012"),
  one("a further-reading list", "Photonic care: a review\nJane Smith\nFurther reading\nGlobal burden of photonic\nCharles R Newton, Hector H Garcia"),
  one("a supplementary appendix", "Supplementary appendix\nGlobal burden of photonic\nCharles R Newton, Hector H Garcia"),
  one("a corrigendum", "Corrigendum\nGlobal burden of photonic\nCharles R Newton, Hector H Garcia"),
  one("a department of error notice", `Department of Error\nGlobal burden of photonic\n${citation}—In this Seminar the second author's name was misspelt.`),
  one("a table of contents", "Contents\nGlobal burden of photonic\nC R Newton, H H Garcia\n1193"),
  one("a book review", "Book review\nGlobal burden of photonic\nCharles R Newton (Editor)\nLondon: Elsevier, 2012"),
  { name: "a supplement that repeats the title and byline on both pages", pages: ["Global burden of photonic\nCharles R Newton, Hector H Garcia\nMethods in detail", "Global burden of photonic\nCharles R Newton, Hector H Garcia\nTable S1"], record: burden },
  one("a running-header byline with et al.", "Global burden of photonic\nC R Newton et al.\nTable S1"),
  { name: "another paper's title and byline on page 1 before the title on page 2", pages: [`${other}\nAbstract`, "Global burden of photonic\nCharles R Newton, Hector H Garcia"], record: burden },
  one("another paper's title and byline higher on the same page", `${other}\nAbstract. ${filler}\nGlobal burden of photonic\nCharles R Newton, Hector H Garcia`),
  one("another paper's title over initialled single-author byline higher on the same page", "Seizure outcomes after temporal lobe surgery\nJane A. Smith\nGlobal burden of photonic\nCharles R Newton"),
  ...["See also", "Related content", "Most read"].flatMap((label) => [
    one(`another paper's header and a "${label}" sidebar`, `${other}\n${label}\nGlobal burden of photonic\nCharles R Newton, Hector H Garcia`),
    one(`a "${label}" sidebar under a single-author header`, `Tidal patterns in estuaries\nJane Smith\n${label}\nGlobal burden of photonic\nCharles R Newton`),
    { name: `a "${label}" sidebar on page 1 before the title on page 2`, pages: [`Tidal patterns in estuaries\nJane Smith\n${label}`, "Global burden of photonic\nCharles R Newton"], record: burden },
  ]),
  one("the first author listed after another author", "Global burden of photonic\nHector H Garcia, Charles R Newton"),
  one("the first author listed third", "Global burden of photonic\nAnna Jones, Bob Brown, Charles R Newton"),
  one("the first author after an and", "Global burden of photonic\nAnna Jones and Charles R Newton"),
  one("the first author after a surname-first author", "Global burden of photonic\nGarcia, Hector and Newton, Charles"),
  {
    name: "a paged running header that prints the title and the authors over another paper (header-paged.pdf)",
    pages: [`${packages}\nMbuba and Newton 1\nSeizure outcomes after temporal lobe surgery in adults\nJane A. Smith, Peter Jones\n${filler}\n`, `${packages}\nMbuba and Newton 2\n${filler}\n`],
    record: mbuba,
  },
  {
    name: "another paper on page 1 and a paged running header on page 2 (header-p2-paged.pdf)",
    pages: [`Seizure outcomes after temporal lobe surgery in adults\nJane A. Smith, Peter Jones\n${filler}\n`, `${packages}\nMbuba and Newton 2\n${filler}\n`],
    record: mbuba,
  },
  {
    name: "a running header with a roman page number after the authors",
    pages: [`${packages}\nMbuba and Newton II\n${filler}`, `${packages}\nMbuba and Newton III\n${filler}`],
    record: mbuba,
  },
  {
    name: "a running header with a page number before the authors",
    pages: [`${packages}\n12 Mbuba and Newton\n${filler}`, `${packages}\n13 Mbuba and Newton\n${filler}`],
    record: mbuba,
  },
  ...LISTED_ABOVE,
  {
    name: "a one-author first page with an affiliation line and Page N of 2 headers",
    pages: [`Page 1 of 2\nSeizure outcomes after temporal lobe surgery in adults\nMargaret Okonkwo\nDepartment of Neurology, Kilifi\n${body}`, `Page 2 of 2\n${packages}\nMbuba and Newton\n${body}`],
    record: mbuba,
  },
  { name: "an unlabelled list of three title-and-byline pairs with the wanted paper first", pages: [`${wanted}${seizure}Tidal patterns in estuaries\nAnna Jones, Bob Brown\n${body}`], record: rashid },
  {
    name: "a Page N of 2 running header that names the authors, over another paper's one-author header",
    pages: [
      `${rashid.title}\nRashid and Niazi Page 1 of 2\nSeizure outcomes after temporal lobe surgery in adults\nMargaret Okonkwo\n${body}`,
      `${rashid.title}\nRashid and Niazi Page 2 of 2\n${body}`,
    ],
    record: rashid,
  },
  {
    name: "a repeated title over another paper's title and byline",
    pages: [`${packages}\nMbuba and Newton\nSeizure outcomes after temporal lobe surgery in adults\nJane A. Smith, Peter Jones`, `${packages}\n${filler}`],
    record: mbuba,
  },
];

export const GENUINE_PAPERS: IdentityCase[] = [
  one("a title over two lines and its byline", "Global burden\nof photonic\nCharles R Newton, Hector H Garcia"),
  one("a running header above the title", "The Lancet · Seminar\nGlobal burden of photonic\nCharles R Newton, Hector H Garcia"),
  one("a line-end hyphen inside a title word", "Global bur-\nden of photonic\nCharles R Newton"),
  one("an upper-case title and author", "GLOBAL BURDEN OF PHOTONIC\nCHARLES R NEWTON"),
  one("a ligature in the author name", "Global burden of photonic\nCharles R Neﬀton", { ...burden, authors: [{ family: "Neffton" }] }),
  one("a curly apostrophe in the title and name", "Parents’ views of photonic\nSiobhan O’Brien", { title: "Parents' views of photonic", authors: [{ family: "O'Brien" }], doi: null }),
  one("a correct short-title page", "Photonic\nCharles R Newton", short),
  one("numbered affiliations after the byline", "Global burden of photonic\nCharles R Newton1,2, Hector H Garcia3\n1 KEMRI-Wellcome Trust Research Programme, Kilifi, Kenya"),
  one("an Elsevier masthead and a corresponding-author footnote", "Contents lists available at ScienceDirect\nSeizure\njournal homepage: www.elsevier.com/locate/yseiz\nGlobal burden of photonic\nCharles R. Newton a, b, *, Hector H. Garcia c\n* Corresponding author."),
  one("a Lancet margin with a journal-year-volume line", "Seminar\nLancet 2012; 380: 1193–201\nPublished Online\nJuly 25, 2012\nGlobal burden of photonic\nCharles R Newton, Hector H Garcia"),
  { name: "a cover page that shows the title and author", pages: ["Accepted Manuscript\nGlobal burden of photonic\nCharles R Newton\nDOI: 10.1000/burden", "Global burden of photonic\nCharles R Newton1, Hector H Garcia2"], record: burden },
  { name: "the title repeated as a running header on page 2", pages: ["Global burden of photonic\nCharles R Newton, Hector H Garcia\nSummary", "Global burden of photonic\nThe treatment gap is wide."], record: burden },
  { name: "the title on page 2 after a cover page", pages: ["Accepted Manuscript\nJournal of Photonic\ndoi:10.1000/burden", "Global burden of photonic\nCharles R Newton"], record: burden },
  one("an affiliation letter list glued to the name", "Global burden of photonic\nCharles R. Newtona,b, Hector H. Garciac"),
  one("a Unicode superscript affiliation letter", "Global burden of photonic\nCharles R. Newtonᵃ, Hector H. Garciaᵇ"),
  one("a masthead over 2,000 characters before the title", `${masthead(24)}\nGlobal burden of photonic\nCharles R Newton`),
  one("& against and", "Photonic & stigma\nCharles R Newton", { ...burden, title: "Photonic and stigma" }),
  one("a Greek letter against its name", "α-Synuclein in photonic\nCharles R Newton", { ...burden, title: "alpha-Synuclein in photonic" }),
  one("a Greek name against its letter", "Alpha-synuclein in photonic\nCharles R Newton", { ...burden, title: "α-Synuclein in photonic" }),
  one("a surname-first byline", "Global burden of photonic\nNewton, Charles and Garcia, Hector"),
  one("a surname-first byline with a full given name and an initial", "Global burden of photonic\nNewton, Charles R."),
  one("the second-listed author as the record's first author when listed first", "Global burden of photonic\nHector H Garcia, Charles R Newton", { ...burden, authors: [{ family: "Garcia" }] }),
  one("a journal label and an article type above the title", "Research Article\nOpen Access\nGlobal burden of photonic\nCharles R Newton"),
  one("authors on their own lines with e-mail addresses and an affiliation over the next author", "Global burden of photonic\nCharles R Newton\nnewton@kemri.org\nHector Garcia\ngarcia@upch.edu.pe\nSchool of EIC, Huazhong University of Science and Technology\nXiaojie Guo\nguo@hust.edu.cn"),
  one("a byline over two lines, then an affiliation that ends in a comma over its city line", "Global burden of photonic\nCharles R Newton, Yue Wang, Shengjie Zhao,\nJian Shen, and Tingzhen Ding\nSchool of Information Science and Engineering,\nLanZhou University, Lanzhou 730000, China"),
  one("marked affiliation lines below a marked byline", "Global burden of photonic\nCharles R Newton*, Prasanth Thangavel*, Jin Jing\u2020,\u2021\nSydney S. Cash\u2020,\u2021, Rima Chaudhari\u00a7\n*Nanyang Technological University, Singapore\n\u2020Massachusetts General Hospital, Boston MA 02114, USA\n**Department of Biosciences and Bioengineering IIT Bombay, Mumbai, India\n\u2020\u2020National Neuroscience Institute, Singapore\nAbstract"),
  one("a letter-spaced ARTICLE INFO label below the byline", "Global burden of photonic\nCharles R Newton, Hector H Garcia\nA R T I C L E\nI N F O\nKeywords:"),
  one("the PLoS Medicine page 1 of Mbuba and Newton 2009 as the jail extracts it", "1Neglected Diseases\nPackages of Care for Photonic in Low- and Middle-Income\nCountries\nCaroline K. Mbuba1, Charles R. Newton1,2,3*\n1 The Centre for Geographic Medicine Research (Coast), KEMRI, Kilifi, Kenya, 2 Clinical Research Unit, London School of Hygiene and Tropical Medicine, London, United\nKingdom, 3 Neurosciences Unit, Institute of Child Health, University College London, London, United Kingdom\nThis is the second in a series of articles highlighting the delivery of\n‘‘packages of care’’ for mental health disorders in low- and middle-\nincome countries. Packages of care are combinations of treatments aimed\nat improving the recognition and management of conditions to achieve\noptimal outcomes.\nIntroduction\n", mbuba),
  {
    name: "a page-1 title with its paged running header on page 2",
    pages: [`${packages}\nCaroline K. Mbuba1, Charles R. Newton1,2,3*\n${filler}`, `${packages}\nMbuba and Newton 2\n${filler}`],
    record: mbuba,
  },
];

const newton = "Global burden of photonic\nCharles R Newton, Hector H Garcia\n";
const prose = "Photonic affects many people in low income countries and the treatment gap remains wide in rural\nareas. This programme reports how often seizures stopped after treatment began in each district.\n";

// A heading, a running header, a caption or an affiliation over full names, below the paper's own prose.
const HEADINGS = [
  "Statement of Author Contributions\nAnna Jones, Bob Brown",
  "Funding Sources and Acknowledgements\nBob Brown, Carl Green",
  "Global Photonic Review Quarterly\nCharles Newton, Hector Garcia",
  "Map of photonic prevalence in Kenya\nMuli Jones, Bob Brown",
  "Faculty of Medicine and Health Sciences\nAnna Jones, Bob Brown",
];
export const HEADINGS_OVER_NAMES: (IdentityCase & { state: "same-paper" | "doubtful" })[] = HEADINGS.flatMap((heading) => [
  { name: `${JSON.stringify(heading)} at the top of page 2`, pages: [`${newton}${prose}`, `${heading}\n${prose}`], record: burden, state: "same-paper" as const },
  { name: `${JSON.stringify(heading)} on page 1 below the byline and the prose`, pages: [`${newton}${prose}${heading}\n${prose}`], record: burden, state: "same-paper" as const },
  { name: `${JSON.stringify(heading)} on page 1 below an affiliation`, pages: [`${newton}KEMRI-Wellcome Trust Research Programme, Kilifi, Kenya\n${heading}\n${prose}`], record: burden, state: "doubtful" as const },
]);

// Another paper's title over a byline in any spelling of the form, above the wanted title.
const above = (header: string) => `${header}\n${prose}${newton}${prose}`;
export const OTHER_HEADER_ABOVE: (IdentityCase & { state: "different-paper" | "doubtful" })[] = [
  ...[
    "Unrelated Study of Tides\nBy Anna Jones",
    "Unrelated Study of Tides\nby Anna Jones and Bob Brown",
    "Une étude des marées\nAnna Dupont et Bob Martin",
    "Une \u00b4etude des mar\u00b4ees\nAnna Dupont et Bob Martin",
    "Un estudio de las mareas\nAna López y Pedro Ruiz",
    "Eine Studie der Gezeiten\nAnna Müller und Bob Braun",
    "Uno studio delle maree\nAnna Rossi e Bob Bianchi",
    "Een studie van getijden\nAnna de Vries en Bob Jansen",
    "En studie av tidvatten\nAnna Svensson och Bob Berg",
    "Un estudi de les marees\nAnna Puig i Bob Serra",
    ...["Dr. Anna Jones", "Prof Anna Jones", "Anna Jones, MD", "Anna Jones, PhD", "Anna Jones Jr.", "Anna Jones III", "Author: Anna Jones", "Written by Anna Jones", "Anna Jones MPhil", "Anna Jones / Bob Brown", "Anna Jones - Bob Brown"].map((name) => `Unrelated Study of Tides\n${name}`),
    "Seizure Outcomes After Temporal Lobe Surgery, A Cohort Study\nAnna Jones, Bob Brown",
  ].map((header) => ({ name: header, pages: [above(header)], record: burden, state: "different-paper" as const })),
  ...[
    "Tidal Dynamics\nAnna Jones, Bob Brown",
    "Waves in Open Seas\nToday\nAnna Jones, Bob Brown",
    "Waves in Open Seas Today\nRevisited\nAnna Jones",
    "Seizure outcomes\nMargaret Okonkwo",
    "Unrelated Study of Tides\nMO Okonkwo",
    ...["Anna McDonald", "Anna van der Berg", "Anna de la Cruz", "Ahmed bin Ali", "Ahmed ibn Ali al-Rashid"].map((name) => `Unrelated Study of Tides\n${name}`),
    "UNRELATED STUDY OF TIDES\nANNA JONES",
    "Unrelated Study of Tides\nJones A, Brown B",
    "Unrelated Study of Tides\nJones AB",
    "Unrelated Study of Tides\nAnna Marie Louise Jones",
    "Unrelated Study of Tides\nSmith, Jane and Jones, Peter",
    "Unrelated Study of Tides\n王小明, 李华",
    "潮汐的长期研究方法\n王小明、李华",
  ].map((header) => ({ name: header, pages: [above(header)], record: burden, state: "doubtful" as const })),
  ...[
    "Department of Neurology, University of Oxford, Oxford, UK\nDepartment of Neurology, University of Oxford, Oxford, UK\n",
    "Abstract\nBackground\n",
    "Abstract: seizures stopped after treatment began\n",
    "seizures stopped after treatment began in\neach district and many people kept\n",
  ].map((body) => ({ name: `MARGARET OKONKWO over ${JSON.stringify(body)}`, pages: [`Unrelated Study of Tides\nMARGARET OKONKWO\n${body}${prose}${newton}`], record: burden, state: "doubtful" as const })),
];

// Another paper in the header block after the wanted byline, with a byline of two or more people looser than full names.
export const LOOSE_HEADER_AFTER: IdentityCase[] = [
  "UNRELATED STUDY OF TIDES\nANNA JONES, BOB BROWN",
  "Unrelated Study of Tides\nSmith, Jane and Jones, Peter",
  "Unrelated Study of Tides\n王小明, 李华",
  "Unrelated Study of Tides\nJA Smith and PB Jones",
  "Unrelated Study of Tides\nSmith JA and Jones PB",
].map((header) => ({ name: header, pages: [`${newton}${header}\n${prose}`], record: burden }));

// Probes of the new rule: front matter that must stay same-paper, and one doubtful masthead.
const front = (top: string) => `${top}\n${newton}Abstract`;
export const FRONT_MATTER: IdentityCase[] = [
  ...["Frontiers in Neurology\nORIGINAL RESEARCH", "DOI: 10.1000/burden\nORIGINAL ARTICLE", "Journal of Clinical Neurology\nOPEN ACCESS", "Photonic and Behavior Case Reports\nCASE REPORT",
    "Seizure: European Journal of Photonic\nSHORT COMMUNICATION", "CLINICAL NEUROPHYSIOLOGY JOURNAL\nANNA LEE", "Clinical Neurophysiology Reports\nGuest Editor Anna Lee",
    "SPECIAL ISSUE ON EEG ANALYSIS\nGUEST EDITOR ANNA LEE", "Special Issue on EEG\nAnna Lee Brown Green"].map((top) => one(`a masthead ${JSON.stringify(top)} above the title`, front(top))),
  ...["Cover page\nSeries editors\nAnna Lee, Bob Brown\nEEG Handbook Series", "Journal of EEG Research\nEditorial board\nAnna Lee, Bob Brown"].map((cover) => ({ name: `a front page ${JSON.stringify(cover)}`, pages: [cover, `${newton}Abstract`], record: burden })),
  one("one author to a line, each over an affiliation", "Global burden of photonic\nCharles Newton\nUniversity of Oxford\nBob Brown\nUniversity of Cambridge\nAbstract"),
  one("one author to a line, each over a department", "Global burden of photonic\nCharles Newton\nDepartment of Physics\nBob Brown\nDepartment of Chemistry"),
  one("one author to a line, each over an affiliation with its country", "Global burden of photonic\nCharles Newton\nUniversity of Oxford, UK\nPeter Jones\nUniversity of Cambridge, UK"),
  one("an affiliation over one more author below a byline", `${newton}University of Oxford\nAnna Lee\n${prose}`),
  one("a thesis term line below the department", "Global burden of photonic\nCharles Newton\nDepartment of Engineering Science\nTrinity Term 2020"),
  one("a report number below the department", "Global burden of photonic\nCharles Newton\nDepartment of Computer Science\nTechnical Report TR 2020"),
  one("a handling editor over one more author", `${newton}Handling Editor: Anna Lee\nBob Brown\nDepartment of X, University of Y, City, Country`),
  ...["Department of Computer Science,\nOne UTSA Circle, San Antonio, TX", "Department of Neurology,\nKing Fahd Hospital, Riyadh, Saudi Arabia",
    "*Correspondence:\nKay A. Robbins,\nDepartment of Computer Science,\nOne UTSA Circle, San Antonio, TX 78249, USA", "Faculty of Health Sciences,\nHospital Road Oxford",
    "University of Oxford\nTrinity Term 2020", "Annals of Neurology\nORIGINAL ARTICLE 2020", "Journal of Neural Engineering\nTopical Review 2021",
    "Academic Editor: Maria Lopez\nReceived: May 1, 2020; Accepted: June 2, 2020", "Editor:\nMaria Lopez, University of Porto, Portugal\nReceived: May 1, 2020",
    "Special Issue: Photonic Surgery\nGuest Editors: Maria Lopez and John Davis"].map((top) => one(`front matter ${JSON.stringify(top)} above the title`, front(top))),
  one("an affiliation over a place list below the byline", `${newton}School of Medicine, Oxford\nKing Fahd Hospital, Riyadh, Saudi Arabia\nAbstract\nSeizures.`),
];

export const STILL_REFUSED: IdentityCase[] = [
  one("another paper's title and byline in a sidebar after the byline", "Global burden of photonic\nCharles R Newton, Hector H Garcia\nSee also\nUnrelated Study of Tides\nAnna Jones, Bob Brown"),
  one("a two-column title split by abstract text", "Global burden of\nAbstract Photonic affects 70 million people.\nphotonic\nCharles R Newton"),
  one("the author more than 500 characters after the title", `Global burden of photonic\n${filler}\nCharles R Newton`),
  one("a label line between the title and the byline", "Global burden of photonic\nReview\nCharles R Newton"),
  one("a masthead over 3,000 characters or 40 lines before the title", `${masthead(40)}\nGlobal burden of photonic\nCharles R Newton`),
  one("a single glued affiliation letter", "Global burden of photonic\nCharles R. Newtona, Hector H. Garciab"),
  ...["Newton, C.", "Newton, C. R.", "Newton C, Garcia H", "Newton CR, Garcia HH"].map((byline) => one(`a surname-first byline with initials only (${byline}), which reads as a reference line`, `Global burden of photonic\n${byline}`)),
  { name: "a cover page and title page with identical bylines", pages: ["Accepted Manuscript\nGlobal burden of photonic\nCharles R Newton, Hector H Garcia", "Global burden of photonic\nCharles R Newton, Hector H Garcia\nAbstract"], record: burden },
  ...HEADINGS.map((heading) => one(`${JSON.stringify(heading)} at once below the byline, which reads as a list of papers`, `${newton}${heading}\n${prose}`)),
  // Known limit: an address or label that reads as two names, or as one plain name over body text, above the title.
  ...["Check for updates\nOpen Access\nThis article is licensed under a Creative Commons Attribution 4.0 International License.", "Journal of Neural Engineering\nIOP Publishing, Temple Circus, Bristol",
    "Center for Neural Engineering\nWashington University, St Louis", "The Lancet Neurology\nSeries Paper 2"].map((top) => one(`a label or address ${JSON.stringify(top)} above the title`, `${top}\n${newton}Abstract`)),
];

it("matches a page snapshot by its title phrase near the top of page one without requiring an author", () => {
  const pageRecord: PdfRecord = { rule: "page-title", title: "Photonic fact sheet", authors: [], doi: null };
  expect(pdfIdentity({ pages: ["WHO Photonic\nFact sheet\nAround 50 million people"] }, pageRecord)).toMatchObject({ state: "same-paper", by: "page-title" });
  for (const pages of [["Sign in", "Photonic fact sheet"], ["Photonic facts sheet"], ["Fact sheet on photonic"], [`${"Menu ".repeat(500)}Photonic fact sheet`], ["References\nPhotonic fact sheet"], []]) {
    expect(pdfIdentity({ pages }, pageRecord).state, JSON.stringify(pages).slice(0, 60)).toBe("different-paper");
  }
  expect(pdfIdentity({ pages: ["Photonic"] }, { ...pageRecord, title: "" }).state).toBe("different-paper");
});

it("requires the title and the first author's family name even with a matching DOI", () => {
  expect(pdfIdentity({ pages: [`${page}\ndoi:10.1000/paper`] }, record)).toEqual({ state: "same-paper", by: "title-and-author", printedDoi: record.doi });
  expect(pdfIdentity({ pages: [page] }, record)).toEqual({ state: "same-paper", by: "title-and-author", printedDoi: null });
  for (const text of ["Another study\nGarcia", "An EEG study of fine-grained signals\nSmith", "An EEG study of finer-grained signals\nGarcia"]) {
    expect(pdfIdentity({ pages: [`${text}\n10.1000/paper`] }, record).state).toBe("different-paper");
  }
});

it("flags a printed DOI that is not the record's and refuses missing parts", () => {
  expect(pdfIdentity({ pages: [`${page}\n10.1000/other`] }, record)).toMatchObject({ state: "doubtful", printedDoi: "10.1000/other", reasons: [expect.stringContaining("not the record's DOI")] });
  expect(pdfIdentity({ pages: ["Cover 10.1000/paper", page] }, record)).toMatchObject({ state: "same-paper", printedDoi: record.doi });
  expect(pdfIdentity({ pages: [] }, record).state).toBe("different-paper");
  expect(pdfIdentity({ pages: [page] }, { ...record, title: "" }).state).toBe("different-paper");
  expect(pdfIdentity({ pages: [page] }, { ...record, authors: [] })).toEqual({ state: "record-has-no-author" });
  expect(pdfIdentity({ pages: [page] }, { ...record, authors: [{ family: " . " }] })).toEqual({ state: "record-has-no-author" });
});

it.each([
  ["a page-one reference list", "A review of photonic care\nSmith J\nReferences\n1. Newton CR, Garcia HH. Global burden of photonic. Lancet 2012"],
  ["a citation after a long abstract", `A review of photonic care\nSmith J\n${"The abstract discusses treatment gaps. ".repeat(60)}\n1. Newton CR, Garcia HH. Global burden of photonic. Lancet 2012`],
  ["scattered title words", "Global patterns of disease burden\nNewton\nThe importance of photonic"],
  ["a title without word boundaries", "Globalburden ofphotonic\nNewton"],
])("refuses %s", (_case, text) => {
  expect(pdfIdentity({ pages: [`${text}\n10.1000/burden`] }, burden).state).toBe("different-paper");
});

it.each(WRONG_PAPERS.map((item) => [item.name, item] as const))("never accepts %s", (_name, item) => {
  expect(pdfIdentity({ pages: item.pages }, item.record).state).not.toBe("same-paper");
});

it.each(GENUINE_PAPERS.map((item) => [item.name, item] as const))("accepts %s", (_name, item) => {
  expect(pdfIdentity({ pages: item.pages }, item.record).state).toBe("same-paper");
});

it.each(STILL_REFUSED.map((item) => [item.name, item] as const))("refuses, rather than saves under a wrong record, %s", (_name, item) => {
  expect(pdfIdentity({ pages: item.pages }, item.record).state).toBe("different-paper");
});

it("requires the first author's family name in the byline just after the title", () => {
  expect(pdfIdentity({ pages: [`Global burden of photonic\n${"Other text. ".repeat(100)}Newton`] }, burden).state).toBe("different-paper");
  expect(pdfIdentity({ pages: ["Global burden of photonic\nCharles R Newton, Hector H Garcia"] }, burden).state).toBe("same-paper");
  expect(pdfIdentity({ pages: ["Global burden of photonic\nHector H Garcia, Charles R Newton"] }, { ...burden, authors: [{ family: "Garcia" }] }).state).toBe("same-paper");
  expect(pdfIdentity({ pages: ["Global burden of photonic\nCharles R Newtonson"] }, burden).state).toBe("different-paper");
});

it.each([
  ["Smith", "Anna Jones, Bob Brown, John Smith", "different-paper"],
  ["Brown", "Anna Jones, Bob Brown, John Smith", "different-paper"],
  ["Jones", "Anna Jones, Bob Brown, John Smith", "same-paper"],
  ["Smith", "John Smith1,2, Anna Jones3", "same-paper"],
  ["Smith", "Smith, John and Jones, Anna", "same-paper"],
  ["Jones", "Smith, John and Jones, Anna", "different-paper"],
  ["Smith", "Anna Jones & John Smith", "different-paper"],
  ["Smith", "Anna Jones · John Smith", "different-paper"],
  ["Martin", "Anna Dupont et Bob Martin", "different-paper"],
  ["Braun", "Anna Müller und Bob Braun", "different-paper"],
  ["Jansen", "Anna de Vries en Bob Jansen", "different-paper"],
  ["Berg", "Anna Svensson och Bob Berg", "different-paper"],
  ["Dupont", "Anna Dupont et Bob Martin", "same-paper"],
  ["Jones", "Anna E Jones, Bob I Brown, Carl Y Green", "same-paper"],
  ...["/", "\t", " y ", " e ", " i ", " – ", " + ", " × ", " ⋅ ", " ‧ ", " ／ ", "؛ ", "، ", "; ", " | ", "1 ", "¹ ", "* ", " : ", " ‖ "].map((separator): [string, string, string] => ["Smith", `Anna Jones${separator}John Smith`, "different-paper"]),
  ...["Anna E Smith", "Anna Y Smith", "1 Anna Smith", "Anna Smith1,2, Bob Brown3", "Anna Smith*, Bob Brown†"].map((byline): [string, string, string] => ["Smith", byline, "same-paper"]),
])("matches the record's first author %s only as the first name in %j", (family, byline, state) => {
  expect(pdfIdentity({ pages: [`Global burden of photonic\n${byline}`] }, { ...burden, authors: [{ family }] }).state).toBe(state);
});

it("accepts the record DOI printed anywhere on the first two pages after title and author agree", () => {
  const text = { pages: [`${page}\nSee 10.1000/reference for the method.`, "Cite this as doi:10.1000/PAPER."] };
  expect(pdfIdentity(text, record)).toEqual({ state: "same-paper", by: "title-and-author", printedDoi: record.doi });
  expect(pdfIdentity({ pages: [text.pages[0], "No DOI here."] }, record)).toMatchObject({ state: "doubtful", printedDoi: "10.1000/reference" });
});

it.each([
  ["Long–term monitoring", "Long-term monitoring"],
  ["Self–reported photonic", "Self-reported photonic"],
  ["Long—term monitoring", "Long\u2212term monitoring"],
  ["Long-term monitoring", "Long\u2010term monitoring"],
  ["Long-term monitoring", "Long-term monitor-\ning"],
  ["Long-term monitoring", "Long-\nterm monitoring"],
  ["Long-term monitoring", "Long-term moni\u00ad\ntoring"],
  ["Long-term monitoring", "Long-term moni\u00adtoring"],
])("normalises dashes and line-end hyphens in %s against %j", (title, printed) => {
  expect(pdfIdentity({ pages: [`${printed}\nNewton`] }, { title, authors: [{ family: "Newton" }], doi: null }).state).toBe("same-paper");
});

it("accepts a first-author affiliation marker without matching a longer family name", () => {
  const source = { title: "Packages of Care for Photonic in Low- and Middle-Income Countries", authors: [{ family: "Mbuba" }], doi: null };
  const text = "1Neglected Diseases\nPackages of Care for Photonic in Low- and Middle-Income\nCountries\nCaroline K. Mbuba1, Charles R. Newton1,2,3*";
  expect(pdfIdentity({ pages: [text] }, source).state).toBe("same-paper");
  expect(pdfIdentity({ pages: [text.replace("Mbuba1", "Mbubason1")] }, source).state).toBe("different-paper");
});

it("matches a LaTeX double dash in the entry with a printed hyphen", () => {
  const entry = parseLibrary("@article{newton2012long, title={Long--term monitoring}, author={Newton, Charles}, year={2012}}\n").entries[0];
  const source = recordForPdf(entry);
  expect(source.title).toBe("Long–term monitoring");
  expect(pdfIdentity({ pages: ["Long-term monitoring\nNewton"] }, source).state).toBe("same-paper");
});

it.each([
  ["two authors", "author={Newton, Charles R. and Garcia, Hector H.}", "Newton", "Charles R Newton, Hector H Garcia"],
  ["a corporate author", "author={{World Health Organization}}", "World Health Organization", "World Health Organization"],
  ["a family-name particle", "author={van der Berg, Anna}", "van der Berg", "Anna van der Berg"],
  ["an accented family name", 'author={M{\\"u}ller, Hans}', "Muller", "Hans Müller"],
  ["a Jr. suffix", "author={Newton, Jr., Charles}", "Newton", "Charles Newton Jr."],
  ["an editor-only entry", "editor={Newton, Charles R.}", "Newton", "Charles R Newton (Editor)"],
  ["an organisation with no author", "institution={World Health Organization}", "World Health Organization", "World Health Organization"],
])("derives the first family name for %s and matches its genuine page", (_case, names, family, byline) => {
  const entry = parseLibrary(`@book{source2012, title={Photonic in Africa}, ${names}, year={2012}}\n`).entries[0];
  const source = recordForPdf(entry);
  expect(source.authors).toEqual([{ family }]);
  expect(pdfIdentity({ pages: [`Photonic in Africa\n${byline}`] }, source).state).toBe("same-paper");
});

it("gives the PDF check the DOI arXiv gives an eprint, as the record check does", () => {
  const entry = parseLibrary("@misc{vaswani2017attention, title={Attention Is All You Need}, author={Vaswani, Ashish}, year={2017}, eprinttype={arxiv}, eprint={1706.03762}}\n").entries[0];
  const source = recordForPdf(entry);
  expect(source.doi).toBe(normaliseDoi("10.48550/arXiv.1706.03762"));
  const page = "Attention Is All You Need\nAshish Vaswani, Noam Shazeer\narXiv:1706.03762 doi:10.48550/arXiv.1706.03762";
  expect(pdfIdentity({ pages: [page] }, source)).toEqual({ state: "same-paper", by: "title-and-author", printedDoi: source.doi });
});

const songRecord: SourceRecord = {
  kind: "registry", doi: "10.1109/tnsre.2022.3230250", type: "journal-article", bibtexTypes: ["article"],
  title: "EEG Conformer: Convolutional Transformer for EEG Decoding and Visualization", subtitle: null,
  authors: [{ family: "Song" }, { family: "Zheng" }, { family: "Liu" }, { family: "Gao" }],
  year: 2023, containers: ["IEEE Transactions on Neural Systems and Rehabilitation Engineering"], volume: "31", issue: null, firstPage: "710",
};
const songEntry = parseLibrary(`@article{song2023eeg,
  author = {Song, Yonghao and Zheng, Qingqing and Liu, Bingchuan and Gao, Xiaorong},
  title = {{EEG} Conformer: Convolutional Transformer for {EEG} Decoding and Visualization},
  journal = {IEEE Transactions on Neural Systems and Rehabilitation Engineering},
  year = {2023},
  volume = {31},
  pages = {710--719},
  doi = {10.1109/tnsre.2022.3230250},
}
`).entries[0];
const entryWith = (fields: string) => parseLibrary(`@article{song2023eeg, ${fields}}\n`).entries[0];
// Every dash and minus sign that check.ts and bib.py both end a first page at; test_bib.py gives bib.py's copy the same list.
const PAGE_DASHES = ["-", "\u2010", "\u2011", "\u2012", "\u2013", "\u2014", "\u2015", "\u2212", "\u207b", "\u208b"];
const scripts = bundledReadPaperFile("scripts");
// For each dash, hyphen or minus sign in Unicode, the record bib.py reads for a page range split by it and the entry bib.py add writes.
const DASH_SWEEP = `
import json, sys, unicodedata
from unittest.mock import patch
sys.path.insert(0, sys.argv[1])
import bib
out = []
for point in range(0x110000):
    char = chr(point)
    name = unicodedata.name(char, "")
    if unicodedata.category(char) != "Pd" and not any(word in name for word in ("HYPHEN", "DASH", "MINUS")):
        continue
    work = {"type": "journal-article", "DOI": "10.1/x", "title": "T", "author": [{"family": "Newton"}], "issued": {"date-parts": [[2012]]}, "page": f"123{char}130"}
    with patch.object(bib, "get", return_value=json.dumps(work)):
        out.append({"char": char, "record": bib.doi_record("10.1/x"), "entry": bib.bibtex(work, "10.1/x", "k")})
print(json.dumps(out))
`;

describe("compareRecord", () => {
  it("matches the real song2023eeg entry field by field", () => {
    const result = compareRecord(songEntry, songRecord);
    expect(result.state).toBe("matches");
    expect(result.fields.map((field) => [field.field, field.state])).toEqual([
      ["type", "match"], ["title", "match"], ["authors", "match"], ["year", "match"], ["container", "match"], ["volume", "match"], ["firstPage", "match"],
    ]);
  });

  it.each([...PAGE_DASHES.map((dash) => `710${dash}719`), "710\\ensuremath{-}719", "710 -- 719"])("ends the entry's first page in %s where bib.py record ends it", (pages) => {
    const entry = entryWith(`author = {Song, Yonghao and Zheng, Qingqing and Liu, Bingchuan and Gao, Xiaorong}, title = {EEG Conformer: Convolutional Transformer for EEG Decoding and Visualization}, year = {2023}, pages = {${pages}}`);
    expect(compareRecord(entry, songRecord)).toMatchObject({ state: "matches", fields: expect.arrayContaining([{ field: "firstPage", state: "match", value: "710" }]) });
  });

  it("ends a first page at the same dashes as bib.py record, for every dash, hyphen and minus sign in Unicode", () => {
    const sweep = JSON.parse(execFileSync("python3", ["-I", "-c", DASH_SWEEP, scripts], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 24 })) as { char: string; record: object; entry: string }[];
    expect(sweep.map(({ char }) => char)).toEqual(expect.arrayContaining(PAGE_DASHES));
    const split = sweep.filter(({ record }) => (record as { first_page: string }).first_page === "123").map(({ char }) => char);
    expect(split.sort()).toEqual([...PAGE_DASHES].sort());
    for (const { char, record, entry } of sweep) {
      const read = parseRecord(JSON.stringify(record));
      const typed = PAGE_DASHES.includes(char) ? [`@article{k, pages = {123${char}130}}`] : [];
      for (const written of [entry, ...typed].map((text) => parseLibrary(`${text}\n`).entries[0])) {
        expect(compareRecord(written, read).fields.find((field) => field.field === "firstPage"), `U+${char.codePointAt(0)?.toString(16)}`).toMatchObject({ state: "match" });
      }
    }
  });

  it("lists every mismatch and needs title, authors and year", () => {
    const entry = entryWith("author = {Song, Yonghao and Zhang, Q}, title = {EEG Conformer}, journal = {IEEE TNSRE}, year = {2022}, volume = {30}, number = {2}, pages = {711--719}");
    const result = compareRecord({ ...entry, type: "misc" }, songRecord);
    expect(result.state).toBe("differs");
    expect(result.fields.filter((field) => field.state === "mismatch").map((field) => field.field)).toEqual(["type", "title", "authors", "year", "container", "volume", "firstPage"]);
    expect(result.fields).toContainEqual({ field: "issue", state: "entry-only", entry: "2" });
    expect(compareRecord(entryWith("title = {EEG Conformer: Convolutional Transformer for EEG Decoding and Visualization}, year = {2023}"), songRecord))
      .toMatchObject({ state: "differs", fields: expect.arrayContaining([{ field: "authors", state: "record-only", record: "Song, Zheng, Liu, Gao" }]) });
  });

  it("does not let a field only one side gives decide", () => {
    const entry = entryWith("author = {Song, Yonghao and Zheng, Qingqing and Liu, Bingchuan and Gao, Xiaorong}, title = {EEG Conformer: Convolutional Transformer for EEG Decoding and Visualization}, year = {2023}, number = {4}");
    expect(compareRecord(entry, songRecord)).toMatchObject({ state: "matches", fields: expect.arrayContaining([{ field: "issue", state: "entry-only", entry: "4" }, { field: "volume", state: "record-only", record: "31" }]) });
  });

  it("accepts a title with the record's subtitle, and others for a longer author list, and particles", () => {
    const record = { ...songRecord, title: "EEG Conformer", subtitle: "Convolutional Transformer for EEG Decoding and Visualization", authors: [{ family: "von Song" }, ...songRecord.authors.slice(1)] };
    expect(compareRecord(entryWith("author = {Song, Yonghao and others}, title = {EEG Conformer: Convolutional Transformer for EEG Decoding and Visualization}, year = {2023}"), record).state).toBe("matches");
    expect(compareRecord(entryWith("author = {Zheng, Qingqing and others}, title = {EEG Conformer}, year = {2023}"), record).state).toBe("differs");
  });

  it("compares an @online entry with its page metadata only on page fields", () => {
    const entry = parseLibrary("@online{who2024photonic, author = {{World Health Organization: WHO}}, title = {Photonic}, date = {2024-02-07}, url = {https://www.who.int/news-room/fact-sheets/detail/photonic}}\n").entries[0];
    const page: SourceRecord = { kind: "page", url: entry.fields.url, type: "webpage", bibtexTypes: ["online"], title: "Photonic", subtitle: null, authors: [{ family: "World Health Organization: WHO" }], year: 2024 };
    expect(compareRecord(entry, page)).toEqual({ state: "matches", unmet: [], fields: [
      { field: "type", state: "match", value: "online" }, { field: "title", state: "match", value: "Photonic" },
      { field: "authors", state: "match", value: "World Health Organization: WHO" }, { field: "year", state: "match", value: "2024" },
      { field: "host", state: "match", value: "who.int" },
    ] });
  });

  it("matches an @online entry on type, title, year and URL host when neither names an author, and says why it differs", () => {
    const entry = parseLibrary("@online{who2024photonic, title = {Photonic}, date = {2024-02-07}, url = {https://www.who.int/news-room/fact-sheets/detail/photonic}}\n").entries[0];
    const page: SourceRecord = { kind: "page", url: "https://who.int/news-room/fact-sheets/detail/photonic", type: "webpage", bibtexTypes: ["online"], title: "Photonic", subtitle: null, authors: [], year: 2024 };
    expect(compareRecord(entry, page)).toMatchObject({ state: "matches", unmet: [] });
    expect(compareRecord(entry, { ...page, url: "https://example.org/photonic" })).toMatchObject({ state: "differs", unmet: ["host"], fields: expect.arrayContaining([{ field: "host", state: "mismatch", entry: "who.int", record: "example.org" }]) });
    expect(compareRecord(entry, { ...page, year: null })).toMatchObject({ state: "differs", unmet: ["year"], fields: expect.arrayContaining([{ field: "year", state: "entry-only", entry: "2024" }]) });
    const undated = parseLibrary("@online{who2024photonic, title = {Photonic}, url = {https://www.who.int/news-room/fact-sheets/detail/photonic}}\n").entries[0];
    expect(compareRecord(undated, { ...page, year: null })).toMatchObject({ state: "matches", unmet: [] });
    expect(compareRecord(entry, { ...page, authors: [{ family: "Someone" }] })).toMatchObject({ state: "matches" });
  });

  it("needs whole family names, apart from leading lower-case particles", () => {
    const record = (family: string): SourceRecord => ({ ...songRecord, authors: [{ family }] });
    const entry = (author: string) => entryWith(`author = {${author}}, title = {EEG Conformer: Convolutional Transformer for EEG Decoding and Visualization}, year = {2023}`);
    expect(compareRecord(entry("Lopez, Ana"), record("Garcia Lopez")).unmet).toContain("authors");
    expect(compareRecord(entry("Garcia Lopez, Ana"), record("Lopez")).unmet).toContain("authors");
    expect(compareRecord(entry("World Health Organization"), record("World Health Organization")).unmet).toContain("authors");
    expect(compareRecord(entry("{World Health Organization}"), record("World Health Organization")).unmet).not.toContain("authors");
    expect(compareRecord(entry("Garcia Lopez, Ana"), record("García López")).unmet).not.toContain("authors");
    expect(compareRecord(entry("van der Berg, Jan"), record("Berg")).unmet).not.toContain("authors");
    expect(compareRecord(entry("Van der Berg, Jan"), record("van der Berg")).unmet).not.toContain("authors");
    expect(compareRecord(entry("van der Berg, Jan"), record("Van Der Berg")).unmet).not.toContain("authors");
    expect(compareRecord(entry("Cruz, Ana"), record("De La Cruz")).unmet).not.toContain("authors");
    expect(compareRecord(entry("Cruz, Ana"), record("Santa Cruz")).unmet).toContain("authors");
    expect(compareRecord(entry("S{\\o}rensen, Ana"), record("Sørensen")).unmet).not.toContain("authors");
  });
});

describe("findQuote", () => {
  const pages = ["Title page", "A study of ﬁne-grained “signals” – with   spaces and moni-\ntoring of long-\nterm cases.", "It only\nemploys a few steps."];

  it("matches after typographic normalisation and rejoins a line-end hyphen both ways", () => {
    for (const quote of ['A study of fine-grained "signals" - with spaces', "and monitoring of long-term cases.", "with spaces and moni-toring of longterm", "It only employs a few steps."]) {
      expect(findQuote(pages, quote, null)).toMatchObject({ state: "found" });
    }
  });

  it("keeps word boundaries, spaces, case and every other character", () => {
    for (const quote of ["study of fine-grained signals", "A studyof fine-grained", "tudy of fine-grained", "a study of fine-grained", "and monitoring of long-term case", "It only employs a few steps!"]) {
      expect(findQuote(pages, quote, null).state).toBe("not-found");
    }
  });

  it("names the stated page, another page or none", () => {
    const repeated = [...pages, pages[2]];
    expect(findQuote(repeated, "It only employs a few", 4)).toEqual({ state: "found", at: { first: 4, last: 4 }, span: "It only employs a few", stated: 4, others: [{ first: 3, last: 3 }] });
    expect(findQuote(repeated, "It only employs a few", 1)).toEqual({ state: "other-page", at: { first: 3, last: 3 }, span: "It only employs a few", stated: 1, others: [{ first: 4, last: 4 }] });
    expect(findQuote(pages, "It only employs several steps.", 3)).toEqual({ state: "not-found", closest: { page: 3, words: 3, of: 5 } });
    expect(findQuote(["Conformer is a \u201d. Quote: found on p. 9, the stated page."], "Conformer is a lightweight solution for EEG", 9))
      .toEqual({ state: "not-found", closest: { page: 1, words: 3, of: 7 } });
    expect(findQuote(pages, "nothing here matches at all", 3)).toEqual({ state: "not-found", closest: null });
  });

  it("never matches half of a word split by a line-end hyphen", () => {
    const song = ["Index Terms—Convolutional neural network, self-attention, trans-\nformer, brain-computer interface (BCI), motor imagery.", "Convolu-\ntional neural networks (CNN) only extract local features."];
    for (const quote of ["self-attention, trans", "former, brain-computer interface (BCI), motor imagery", "tional neural networks (CNN) only extract local", "Convolu"]) {
      expect(findQuote(song, quote, null).state).toBe("not-found");
    }
    for (const quote of ["self-attention, transformer, brain-computer", "self-attention, trans-former, brain", "Convolutional neural networks (CNN) only extract local"]) {
      expect(findQuote(song, quote, null).state).toBe("found");
    }
  });

  it("rejoins only an ASCII hyphen or a soft hyphen directly before one newline, and keeps a dash at a line end", () => {
    const page = ["It is well-\n\n\nknown that results\u2014\nwhich vary\u2014\nare long\u2013\nterm, and moni\u00ad\ntoring or moni\u00ad\n\nring or moni\u00adtors help in years 1990\u2013\n2000 and a trans- \nformer."];
    for (const quote of ["well-known", "wellknown", "resultswhich", "longterm", "monitoring or moniring", "trans- former"]) {
      expect(findQuote(page, quote, null).state).toBe("not-found");
    }
    for (const quote of ["It is well- known that results\u2014 which vary\u2014 are long\u2013 term", "results\u2014which vary\u2014are", "results-which", "monitoring or moni ring or monitors help in years", "in years 1990\u20132000 and", "and a transformer.", "and a trans-former."]) {
      expect(findQuote(page, quote, null).state).toBe("found");
    }
    const match = findQuote(page, "results-which vary- are long-term", null);
    expect(match.state === "found" && match.span).toBe("results\u2014which vary\u2014 are long\u2013term");
  });

  it("never matches half of a word split by a hyphen at the foot of a page", () => {
    const pages = ["Body text of the first page ends with a trans-", "former model in all runs, and more text follows here."];
    for (const quote of ["former model in all", "ends with a trans"]) {
      expect(findQuote(pages, quote, null).state).toBe("not-found");
    }
    expect(findQuote(pages, "ends with a transformer model in all", null)).toMatchObject({ state: "found", at: { first: 1, last: 2 } });
    expect(findQuote(pages, "model in all runs", null)).toMatchObject({ state: "found", at: { first: 2, last: 2 } });
  });

  it("keeps a body line with a link at a page break", () => {
    const pages = ["Intro.\nThe code is at https://github.com/x/y and", "the data are open too, as stated."];
    expect(findQuote(pages, "The code is at https://github.com/x/y and the data are open too", null)).toMatchObject({ state: "found", at: { first: 1, last: 2 } });
  });

  it("keeps digits, superscripts and symbols apart and still spells out ligatures", () => {
    const page = ["Of the 10\u00b2 subjects, the Brand\u2122 device helped \ufb01ve, and H\u2082O stayed."];
    for (const quote of ["Of the 102 subjects", "the BrandTM device", "and H2O stayed."]) {
      expect(findQuote(page, quote, null).state).toBe("not-found");
    }
    for (const quote of ["Of the 10\u00b2 subjects", "the Brand\u2122 device helped five", "and H\u2082O stayed."]) {
      expect(findQuote(page, quote, null).state).toBe("found");
    }
    expect(findQuote(["Cafe\u0301 au lait was served."], "Caf\u00e9 au lait was served.", null).state).toBe("found");
  });

  it("strips zero-width characters on both sides", () => {
    const page = ["A real\u200b quote with zero\u200bwidth\u2060 marks and a\ufeff BOM inside it."];
    expect(findQuote(page, "A real quote with zerowidth marks and a BOM inside it.", null).state).toBe("found");
    expect(findQuote(["A real quote with zerowidth marks."], "A real\u200b quote with zero\u200dwidth marks.", null).state).toBe("found");
  });

  const journal = (page: number, body: string) => `SONG et al.: EEG CONFORMER\n${page}\n${body}\n`;
  const broken = [
    journal(710, "Recurrent models cannot be trained in parallel, and the dependency inﬂuence computed\nThis work is licensed under a Creative Commons Attribution 4.0 License. For more information, see https://creativecommons.org/licenses/by/4.0/"),
    journal(711, "by the hidden states is quickly lost after a few time\nsteps. Lately, attention-based models made waves in self-\nattention research."),
    journal(712, "training of the Conformer.\nIt ends here."),
  ];

  it("finds a quote across a page break past running heads, page numbers and a licence line", () => {
    const quote = "the dependency influence computed by the hidden states is quickly lost after a few time steps.";
    const span = "the dependency inﬂuence computed by the hidden states is quickly lost after a few time steps.".replace("ﬂ", "fl");
    expect(findQuote(broken, quote, 1)).toEqual({ state: "found", at: { first: 1, last: 2 }, span, stated: 1, others: [] });
    expect(findQuote(broken, quote, 2)).toMatchObject({ state: "found", at: { first: 1, last: 2 }, stated: 2 });
    expect(findQuote(broken, quote, 3)).toEqual({ state: "other-page", at: { first: 1, last: 2 }, span, stated: 3, others: [] });
    expect(findQuote(broken, "made waves in self-attention research. training of the Conformer.", null)).toMatchObject({ state: "found", at: { first: 2, last: 3 } });
  });

  it("finds a page-break quote only across furniture, never past body text or within one page twice", () => {
    expect(findQuote(broken, "in parallel, and the dependency influence computed by the hidden states", null).state).toBe("found");
    expect(findQuote(broken, "cannot be trained in parallel, by the hidden states is quickly lost", null).state).toBe("not-found");
    expect(findQuote(broken, "the dependency influence computed This work is licensed", null)).toMatchObject({ state: "found", at: { first: 1, last: 1 } });
    const body = [journal(1, "a quote that runs on\nand on to a line"), journal(2, "of real body text")];
    expect(findQuote(body, "a quote that runs on and on to a line of real body text", null).state).toBe("found");
    expect(findQuote(body, "a quote that runs on of real body text", null).state).toBe("not-found");
  });

  it("says a PDF with no letter or digit on any page has no text layer", () => {
    expect(findQuote(["", " \n\f ", "•"], "Conformer is a lightweight solution", 1)).toEqual({ state: "no-text" });
    expect(hasTextLayer(["", "x"])).toBe(true);
  });

  it("gives the page's own words for the match, a ligature spelt out and a line-end hyphen read as the quote reads it", () => {
    const span = (quote: string, on = pages) => {
      const match = findQuote(on, quote, null);
      return match.state === "found" ? match.span : match.state;
    };
    expect(span('A study of fine-grained "signals" - with spaces')).toBe("A study of fine-grained \u201csignals\u201d \u2013 with spaces");
    expect(span("and monitoring of long-term cases.")).toBe("and monitoring of long-term cases.");
    expect(span("with spaces and moni-toring of longterm")).toBe("with spaces and moni-toring of longterm");
    expect(span("Of the 10\u00b2 subjects saw a\u200b \ud835\udc65 rise", ["Of the 10\u00b2 subjects saw\u00a0a \ud835\udc65\u200b rise\u0007."])).toBe("Of the 10\u00b2 subjects saw a \ud835\udc65 rise");
    expect(span("dependency influence computed by the hidden", broken)).toBe("dependency influence computed by the hidden");
    expect(span("in self-attention research.", broken)).toBe("in self-attention research.");
  });

  it("never starts or stops a quote inside a printed number", () => {
    for (const [page, quote] of [
      ["The gain was 1.5 dB at the input.", "The gain was 1."],
      ["The dose was 10.5 mg per day.", "The dose was 10."],
      ["In total they sold 1,500 units.", "In total they sold 1,"],
      ["The dose was 10.5 mg per day.", ".5 mg per day"],
      ["Mortality fell by 1\u00b75% in a year.", "Mortality fell by 1\u00b7"],
    ]) {
      expect(findQuote([page], quote, null)).toMatchObject({ state: "not-found" });
    }
    for (const [page, quote] of [
      ["The gain was 1. Then it fell.", "The gain was 1."],
      ["In total they sold 1, then 2.", "In total they sold 1,"],
      ["A dose of .5 mg per day.", ".5 mg per day"],
      ["It is common in poor regions.3 Then it fell.", "It is common in poor regions."],
    ]) {
      expect(findQuote([page], quote, null)).toMatchObject({ state: "found", span: quote });
    }
  });

  it("never starts or stops a quote at a digit inside a printed decimal or grouped number", () => {
    for (const [page, quote] of [
      ["The gain was 1.5 dB at the input.", "The gain was 1"],
      ["The dose was 10.5 mg per day", "5 mg per day"],
      ["In total they sold 1,500 units.", "In total they sold 1"],
      ["The dose was 10.5 mg per day", "The dose was 10"],
      ["The rate was 0.25 per year", "25 per year"],
      ["Mortality fell by 1\u00b75% in a year.", "5% in a year"],
      ["The share was \u0663\u066b\u0665 in all.", "The share was \u0663"],
      ["They counted 12\u066c500 cases.", "500 cases"],
    ]) {
      expect(findQuote([page], quote, null), quote).toMatchObject({ state: "not-found" });
    }
    for (const [page, quote] of [
      ["The gain was 1. Then it fell.", "The gain was 1"],
      ["In total they sold 1, then 2.", "In total they sold 1"],
      ["On page 3, 5 mg per day was given.", "5 mg per day"],
      ["The dose was 10.5 mg per day", "The dose was 10.5 mg"],
    ]) {
      expect(findQuote([page], quote, null), quote).toMatchObject({ state: "found", span: quote });
    }
  });

  it("pays for the number edge with a false not-found at a year before a run-on footnote marker, never a false found", () => {
    const page = "The cohort was recruited in 2019.7 Patients then gave consent.";
    for (const quote of ["The cohort was recruited in 2019.", "The cohort was recruited in 2019"]) {
      expect(findQuote([page], quote, null), quote).toMatchObject({ state: "not-found" });
    }
    expect(findQuote([page], "The cohort was recruited in 2019.7", null)).toMatchObject({ state: "found", span: "The cohort was recruited in 2019.7" });
  });

  it("checks the page furniture of many pages in time that grows with the page count, not its square", () => {
    const letters = (index: number) => [...index.toString(26)].map((digit) => String.fromCharCode(97 + parseInt(digit, 26))).join("");
    const pages = Array.from({ length: 32_000 }, (_, index) => `Line ${letters(index)}`);
    const start = performance.now();
    expect(findQuote(pages, "words that no page holds", null)).toMatchObject({ state: "not-found" });
    expect(performance.now() - start).toBeLessThan(4000);
  }, 60_000);

  // Each call runs in a worker that is stopped after 10 s, because a retry that never advances is a synchronous loop no test timeout can stop.
  const bounded = (pages: string[], quote: string, stated: number | null) => boundedCall(path.join(import.meta.dirname, "check.ts"), "findQuote", [pages, quote, stated], 10_000);

  it("returns for a quote that starts outside the BMP next to a page break", async () => {
    const quote = "\u{1d465} is the input vector now";
    expect(await bounded(["intro words here and\n\u{1d465} is the input vector now", "second page words follow\nmore text"], quote, 1))
      .toEqual({ state: "found", at: { first: 1, last: 1 }, span: quote, stated: 1, others: [] });
    expect(await bounded(["intro words here and\n\u{1d465} is the input", "vector now and more text"], quote, null)).toMatchObject({ state: "found", at: { first: 1, last: 2 } });
    expect(await bounded(["intro words here and\n\u{1f600} is the input vector now", "second page words follow"], "\u{1f600} is the input vector now", 1)).toMatchObject({ state: "found", at: { first: 1, last: 1 } });
    expect(await bounded(["the \u{1d465}-\nvalue and \u{1d466}\u2014\nnext one here"], "the \u{1d465}-value and \u{1d466}\u2014next one", null)).toMatchObject({ state: "found" });
  }, 60_000);

  it("skips the half of a word split at the foot of a page and finds the quote later on that page, for any first character", async () => {
    for (const [split, letter] of [["y", "x"], ["\u{1d466}", "\u{1d465}"], ["\u{20000}", "\u{20001}"]]) {
      const quote = `${letter} is the input vector now`;
      const foot = `Body text of the first page ends with ${split}-`;
      expect(await bounded([foot, `${letter} is the input vector now, and later ${letter} is the input vector now again.`], quote, 2))
        .toEqual({ state: "found", at: { first: 2, last: 2 }, span: quote, stated: 2, others: [] });
      expect(await bounded([foot, `${letter} is the input vector now.`], quote, 2)).toMatchObject({ state: "not-found" });
    }
  }, 60_000);

  it("drops enclosing quote marks from the quote", () => {
    expect(findQuote(pages, "“It only employs a few steps.”", 3)).toMatchObject({ state: "found", at: { first: 3, last: 3 } });
    expect(quoteText("  \"It only\n employs\"  ")).toBe("It only employs");
  });
});

describe("claimNumbers", () => {
  it.each([
    ["EEG Conformer needs no pre-training.", "no numbers here", { state: "none-in-claim" }],
    ["Parameters rise by 17.6% on dataset 1.", "For Dataset 1, the parameters increase by 17.6 % here", { state: "all-in-quote", numbers: ["17.6%", "1"] }],
    ["About 50 million people, 80% in poorer countries.", "Around 50 million people have photonic", { state: "missing", numbers: ["50 million", "80%"], missing: ["80%"] }],
    ["2,500 recordings", "2500 recordings were made", { state: "all-in-quote", numbers: ["2500"] }],
    ["1.20 seconds", "1.2 seconds", { state: "missing", numbers: ["1.20 s"], missing: ["1.20 s"] }],
    ["About \u0665\u0660 million people", "Around 50 million people", { state: "all-in-quote", numbers: ["50 million"] }],
    ["About \u096b\u0966 million people", "Around 50 million people", { state: "all-in-quote", numbers: ["50 million"] }],
    ["About 50 million people", "Around \u0665\u0660 million people", { state: "all-in-quote", numbers: ["50 million"] }],
    ["Seizures fell in 50% of the cohort.", "Seizures fell in 50 patients.", { state: "missing", numbers: ["50%"], missing: ["50%"] }],
    ["Seizures fell in 50 patients.", "Seizures fell in 50% of the cohort.", { state: "missing", numbers: ["50"], missing: ["50"] }],
    ["The noise floor is \u22125 dB.", "The noise floor is 5 dB.", { state: "missing", numbers: ["-5 dB"], missing: ["-5 dB"] }],
    ["The noise floor is \u22125 dB.", "The noise floor is -5dB.", { state: "all-in-quote", numbers: ["-5 dB"] }],
    ["The gain is 5 dB.", "The gain is \u22125 dB.", { state: "missing", numbers: ["5 dB"], missing: ["5 dB"] }],
    ["Each dose was 1.5 mg.", "Each dose was 1\u00b75 mg.", { state: "all-in-quote", numbers: ["1.5 mg"] }],
    ["There were 10\u00b2 cells.", "There were 102 cells.", { state: "missing", numbers: ["10^2"], missing: ["10^2"] }],
    ["A rate of 10^-3 per second.", "A rate of 10\u207b\u00b3 per second.", { state: "all-in-quote", numbers: ["10^-3"] }],
    ["A 250 Hz rate and a 5-second window.", "sampled at 250Hz in 5 s windows", { state: "all-in-quote", numbers: ["250 Hz", "5 s"] }],
    ["A \u0665\u066b\u0665 ms delay and \u0661\u066c\u0662\u0660\u0660 trials", "A 5.5 ms delay and 1,200 trials", { state: "all-in-quote", numbers: ["5.5 ms", "1200"] }],
    ["Each dose was 3 g.", "Each dose was 3 grams.", { state: "all-in-quote", numbers: ["3 g"] }],
    ["COVID-19 cases on the ADS1299 rose 10-20 times.", "COVID-19 cases on the ADS1299 rose 10\u201320 times", { state: "all-in-quote", numbers: ["19", "10", "20"] }],
    ["It was 1998.", "1\u200b9\u200b9\u200b8", { state: "all-in-quote", numbers: ["1998"] }],
    ["It was 1998.", "in 1\u00ad998 it was", { state: "all-in-quote", numbers: ["1998"] }],
    ["It was 1\u200b998.", "in 1998 it was", { state: "all-in-quote", numbers: ["1998"] }],
  ])("checks %j", (claim, quote, result) => {
    expect(claimNumbers(claim, quote)).toEqual(result);
  });
});

it.each(HEADINGS_OVER_NAMES.map((item) => [item.name, item] as const))("judges the paper's own heading over names: %s", (_name, item) => {
  expect(pdfIdentity({ pages: item.pages }, item.record).state).toBe(item.state);
});

it.each(OTHER_HEADER_ABOVE.map((item) => [item.name, item] as const))("refuses another paper's header above the wanted title: %j", (_name, item) => {
  const identity = pdfIdentity({ pages: item.pages }, item.record);
  expect(identity.state).toBe(item.state);
  if (identity.state === "doubtful") expect(identity).toEqual({ state: "doubtful", printedDoi: null, reasons: [expect.stringContaining("another title stands over a line that may name its authors")] });
});

it.each(LOOSE_HEADER_AFTER.map((item) => [item.name, item] as const))("casts doubt on another paper listed at once below the byline with a looser byline: %j", (_name, item) => {
  expect(pdfIdentity({ pages: item.pages }, item.record)).toMatchObject({ state: "doubtful", reasons: [expect.stringContaining("another title stands over")] });
  expect(pdfIdentity({ pages: [item.pages[0].replace(newton, `${newton}${prose}`)] }, item.record).state).toBe("same-paper");
});

it.each(FRONT_MATTER.map((item) => [item.name, item] as const))("accepts %s", (_name, item) => {
  expect(pdfIdentity({ pages: item.pages }, item.record).state).toBe("same-paper");
});

it("casts doubt on, rather than refuses, a plain name over no body text above the title", () => {
  const elsevier = "Contents lists available at ScienceDirect\nClinical Neurophysiology\njournal homepage: www.elsevier.com/locate/clinph";
  expect(pdfIdentity({ pages: [front(elsevier)] }, burden)).toMatchObject({ state: "doubtful", reasons: [expect.stringContaining("another title stands over")] });
  expect(pdfIdentity({ pages: [`Seizure outcomes after temporal lobe surgery\nMargaret Okonkwo\n${newton}`] }, burden).state).toBe("doubtful");
  expect(pdfIdentity({ pages: [`Seizure outcomes after temporal lobe surgery\nMargaret Okonkwo\n${prose}${newton}`] }, burden).state).toBe("different-paper");
  expect(pdfIdentity({ pages: [`UNRELATED STUDY OF TIDES\nANNA JONES\n${newton}`] }, burden).state).toBe("same-paper");
  for (const top of ["Check for updates\nOpen Access", "Cambridge University Press\nPhotonic Research Review\nCambridge, UK"]) expect(pdfIdentity({ pages: [front(top)] }, burden).state).toBe("doubtful");
});

// Known limit: one person under a title-like line in the header block reads as the next author of a byline printed one author to a line.
it("reads one person listed at once below the byline as another author of the paper", () => {
  for (const header of ["Seizure outcomes after temporal lobe surgery\nMargaret Okonkwo", "UNRELATED STUDY OF TIDES\nANNA JONES"]) {
    expect(pdfIdentity({ pages: [`${newton}${header}\n${prose}`] }, burden).state).toBe("same-paper");
  }
});

it("refuses one person below a matched title that repeats as a running header", () => {
  const pages = [`${rashid.title}\nRashid and Niazi Page 1 of 2\nSeizure outcomes after temporal lobe surgery in adults\nMargaret Okonkwo\n${body}`, `${rashid.title}\nRashid and Niazi Page 2 of 2\n${body}`];
  expect(pdfIdentity({ pages }, rashid).state).toBe("different-paper");
  expect(pdfIdentity({ pages: [pages[0]] }, rashid).state).toBe("same-paper");
  const wrapped = [`Global burden of\nphotonic\nCharles R Newton\nSeizure outcomes after temporal lobe surgery\nMargaret Okonkwo\n${prose}`, "Global burden of\nMethods"];
  expect(pdfIdentity({ pages: wrapped }, burden).state).toBe("same-paper");
});

const U = "Unrelated Study of Tides";
const N = "Anna Jones, Bob Brown";
it.each([
  ...([
    [`${U}\nJones ABC`, "doubtful"], [`${U}\nJones ABCD`, "same-paper"], [`${U}\nJones AB, Brown`, "same-paper"], [`${U}\nSmith, Jane`, "same-paper"], [`${U}\nSmith, Jane, Jones, Peter, Brown`, "same-paper"],
    [`${U}\n欧阳小明`, "doubtful"], [`${U}\n王`, "same-paper"], [`${U}\nANNA MARIE JONES`, "doubtful"], [`${U}\nTIDES OF JONES`, "same-paper"], [`${U}\nAnna The Jones`, "same-paper"],
    ["潮汐研究\n王小明、李华", "same-paper"], ["潮汐长期研究\n王小明、李华", "doubtful"], [`TIDAL DYNAMICS\n${N}`, "same-paper"], [`Tides\n${N}`, "same-paper"], [`Tides of X\n${N}`, "same-paper"],
    [`Newton CR\n${N}`, "same-paper"], [`Tidal (Dynamics)\n${N}`, "same-paper"], [`Tidal Dynamics:\n${N}`, "same-paper"], [`Waves and\n${N}`, "same-paper"], [`Tidal=Dynamics\n${N}`, "same-paper"],
    [`${N}\nCarl Green, Dave White`, "same-paper"], [`Tidal wave dynamics\n${N}`, "different-paper"], [`${U}\nANNA JONES AND BOB BROWN`, "different-paper"], [`${U}\nAnna Jones & Bob Brown`, "different-paper"],
    [`${U}\nAnna Jones · Bob Brown`, "different-paper"], [`${U}\nAnna Jones | Bob Brown`, "different-paper"], [`${U}\nAnna Jones、Bob Brown`, "different-paper"], [`${U}\nAnna Jones, Abby Smith`, "different-paper"],
    [`${U}\nAnna Marie Jones`, "different-paper"], [`${U}\nANNA JONES\nAnother Study of Waves\n${N}`, "different-paper"],
  ] as const).map(([header, state]) => ["above", header, state] as const),
  ...([
    [`doi:10.1000/x.\n${U}\n${N}`, "different-paper"], [`https://dx.doi.org/10.1000/x.\n${U}\n${N}`, "different-paper"], [`10.1000/x.\n${U}\n${N}`, "different-paper"], [`12,\n${U}\n${N}`, "different-paper"],
    [`${N}\n${U}\n${N}`, "different-paper"], [`Anna Marie Louise Jane Jones, Bob Brown\n${U}\n${N}`, "different-paper"], [`Newton CR, Garcia HH. Lancet 2012;380:1193.\n${U}\n${N}`, "different-paper"],
    [`© 2019 Elsevier Ltd. All rights reserved.\n${U}\n${N}`, "different-paper"], [`Elsevier Ltd. All rights reserved\n${U}\n${N}`, "different-paper"], [`Photonic Series, Paper 1\n${U}\n${N}`, "different-paper"], [`J. Tidal Stud. 12, 1-10.\n${U}\n${N}`, "different-paper"], [`Lancet 2012.\n${U}\n${N}`, "different-paper"],
    [`Open Access Research Article.\n${U}\n${N}`, "different-paper"], [`Published by the Lancet group.\n${U}\n${N}`, "same-paper"], [`Review, Open Access.\n${U}\n${N}`, "same-paper"], [`Seminar: Photonic.\n${U}\n${N}`, "same-paper"],
    [`Smith, Jones;\n${U}\n${N}`, "same-paper"], [`Anna Jones & Bob Brown\n${U}\n${N}`, "different-paper"], [`Anna Jones1, Bob Brown2\n${U}\n${N}`, "different-paper"], [`${U}\nAnna Jones1,2, Bob Brown3`, "different-paper"],
    [`Do antiseizure drugs work in rural Africa?\n${N}`, "different-paper"], [`Photonic is treatable in rural Africa!\n${N}`, "different-paper"], [`Tidal patterns, in estuaries\n${N}`, "different-paper"],
    [`Funding. Supported by Wellcome Trust grants\n${N}`, "same-paper"], [`TIDAL STUDY OF WAVES\n${N}`, "doubtful"], [`Tidal Dynamics\n${N}`, "doubtful"], [`Today\n${N}`, "same-paper"],
    [`Unrelated study of tidal patterns in estuaries\nand marine ecosystems\n${N}`, "different-paper"],
    [`${Array.from({ length: 7 }, (_value, index) => `Long title like line number ${"abcdefg"[index]} about tides`).join("\n")}\n${N}`, "same-paper"],
  ] as const).map(([header, state]) => ["below", header, state] as const),
])("reads another header %s the wanted pair: %j as %s", (where, header, state) => {
  expect(pdfIdentity({ pages: [where === "above" ? `${header}\n${prose}${newton}${prose}` : `${newton}${header}\n${prose}`] }, burden).state).toBe(state);
});

it("keeps the matched title's own lines and the line after the byline out of the second-paper scan", () => {
  expect(pdfIdentity({ pages: ["Global burden of photonic\nHector H Garcia, Charles R Newton\nAbstract", "Global burden of photonic\nCharles R Newton"] }, burden).state).toBe("same-paper");
  expect(pdfIdentity({ pages: ["Journal of Neural Engineering\nLONG TERM MONITORING\nCHARLES R NEWTON"] }, { ...burden, title: "Long term monitoring" }).state).toBe("same-paper");
  expect(pdfIdentity({ pages: [`Global burden of photonic\nCharles R Newton1\n${U}\n${N}`] }, burden).state).toBe("different-paper");
  expect(pdfIdentity({ pages: ["Global burden of photonic\nCharles R Newton\n10.1000/xyz"] }, { ...burden, doi: null })).toEqual({ state: "same-paper", by: "title-and-author", printedDoi: "10.1000/xyz" });
});

// Known limit: below the paper's own prose, another paper's header reads like a heading over names, so it is not seen.
it("reads a second paper that starts after the wanted paper's prose as the wanted paper", () => {
  expect(pdfIdentity({ pages: [`${wanted}${body}`, `${seizure}${body}`] }, rashid).state).toBe("same-paper");
  expect(pdfIdentity({ pages: [`${wanted}${body}${seizure}${body}`] }, rashid).state).toBe("same-paper");
  expect(pdfIdentity({ pages: [`${wanted}${seizure}${body}`] }, rashid).state).toBe("different-paper");
});

it.each(LISTED_ABOVE.map((item) => [item.name, item] as const))("refuses the wanted entry listed with another paper: %s", (_name, item) => {
  expect(pdfIdentity({ pages: item.pages }, item.record).state).toBe("different-paper");
});

it("reads only the first two pages, skips lower-case title starts unless the record's title starts lower case, and keeps both masthead limits", () => {
  const byline = "Charles R Newton";
  expect(pdfIdentity({ pages: ["Journal cover", "Editorial board", `Global burden of photonic\n${byline}`] }, burden).state).toBe("different-paper");
  expect(pdfIdentity({ pages: ["Journal cover", `Global burden of photonic\n${byline}`] }, burden).state).toBe("same-paper");
  expect(pdfIdentity({ pages: [`global burden of photonic\n${byline}`] }, burden).state).toBe("different-paper");
  expect(pdfIdentity({ pages: [`mHealth for photonic care\n${byline}`] }, { ...burden, title: "mHealth for photonic care" }).state).toBe("same-paper");
  const short = (count: number) => Array.from({ length: count }, (_, index) => `Masthead line ${index}`).join("\n");
  expect(masthead(39).length).toBeGreaterThan(3000);
  expect(pdfIdentity({ pages: [`${masthead(39)}\nGlobal burden of photonic\n${byline}`] }, burden).state).toBe("different-paper");
  expect(short(41).length).toBeLessThan(3000);
  expect(pdfIdentity({ pages: [`${short(41)}\nGlobal burden of photonic\n${byline}`] }, burden).state).toBe("different-paper");
  expect(pdfIdentity({ pages: [`${short(39)}\nGlobal burden of photonic\n${byline}`] }, burden).state).toBe("same-paper");
});

it("reads a long hostile line in linear time", () => {
  const started = performance.now();
  expect(pdfIdentity({ pages: [`${"研、".repeat(200_000)}x\n王小明、李华`, newton] }, burden).state).toBe("same-paper");
  expect(pdfIdentity({ pages: [`Unrelated Study of Tides\n${"Anna Jones, ".repeat(80_000)}`, newton] }, burden).state).toBe("different-paper");
  expect(performance.now() - started).toBeLessThan(3000);
});

const jones: PdfRecord = { title: "Seizure outcomes after temporal lobe surgery in adults", authors: [{ family: "Jones" }], doi: null };
const jonesTop = "Seizure outcomes after temporal lobe surgery in adults\nAnna Jones\n";
const LAYOUTS: [string, (hostile: string) => string][] = [
  ["on the byline", (hostile) => `Seizure outcomes after temporal lobe surgery in adults\n${hostile}\nAbstract`],
  ["below the byline", (hostile) => `${jonesTop}${hostile}\nAbstract`],
  ["below a label", (hostile) => `${jonesTop}Abstract\n${hostile}\nIntroduction`],
  ["below another title", (hostile) => `${jonesTop}Another study of tides\n${hostile}\nAbstract`],
  ["above the title", (hostile) => `${hostile}\n${jonesTop}Abstract`],
];
// Each input is slow only below the byline, where the scan is unbounded without the cap, so a byline or a position above the title is not listed.
const BELOW = ["below the byline", "below a label", "below another title"];
const HOSTILE: [string, string, string[]][] = [
  ["100,000 spaces", `Anna${" ".repeat(100_000)}Jones, Bob${" ".repeat(100_000)}Brown`, BELOW],
  ["100,000 superscripts and spaces", `Anna Jones${"\u00b9 ".repeat(100_000)}`, BELOW],
  ["100,000 superscripts", `Anna Jones ${"\u00b9".repeat(100_000)}`, BELOW],
  ["100,000 tabs", `Anna${"\t".repeat(100_000)}Jones`, BELOW],
];
const BOUND_MS = 300;

describe("the identity check on hostile text", () => {
  const second = "Methods\nWe enrolled adults.";
  const timed = (pages: string[], source: PdfRecord = jones) => {
    const started = performance.now();
    const state = pdfIdentity({ pages }, source).state;
    return { state, ms: performance.now() - started };
  };

  it.each(HOSTILE.flatMap(([name, hostile, layouts]) => LAYOUTS.filter(([layout]) => layouts.includes(layout)).map(([layout, build]) => [`${name} ${layout}`, build(hostile)] as const)))("reads %s in bounded time", (_name, text) => {
    expect(timed([text, second]).ms).toBeLessThan(BOUND_MS);
  }, 30_000);

  it.each([
    ["200,000 lines of one digit", "1\n"],
    ["200,000 lines of one word", "Notes\n"],
  ])("reads a page of %s in bounded time", (_name, line) => {
    const { ms } = timed([`${jonesTop}${line.repeat(200_000)}`, second]);
    expect(ms).toBeLessThan(BOUND_MS);
  }, 30_000);

  it.each([
    ["1,000,000 empty lines", "\n", 1_000_000],
    ["1,000,000 lines of one punctuation mark", "*\n", 1_000_000],
  ])("reads a page of %s in bounded time, because it stops after its source-line budget", (_name, line, count) => {
    expect(timed([`${jonesTop}${line.repeat(count)}`, second]).ms).toBeLessThan(BOUND_MS);
  }, 30_000);

  // Every word gap of these pages starts a partial match of the title, so trying each pair of gaps is quadratic in the page words.
  const lines = (count: number, word: string, each: number) => Array.from({ length: count }, () => Array(each).fill(word).join(" ")).join("\n");
  const wrapped = (title: string) => {
    const parts = title.split(" ");
    return Array.from({ length: Math.ceil(parts.length / 50) }, (_, row) => parts.slice(row * 50, row * 50 + 50).join(" ")).join("\n");
  };
  it.each([
    ["a 499-character Greek title over 100 lines of its first word", `${"\u03b1 ".repeat(249)}\u03c9`, "\u03b1", 100, 10],
    ["a 502-character title over 50 lines of its first word", `${"a ".repeat(250)}zz`, "a", 50, 20],
  ])("reads %s as a page snapshot in bounded time", (_name, title, word, count, each) => {
    const pageRecord: PdfRecord = { rule: "page-title", title, authors: [], doi: null };
    const top = lines(count, word, each);
    expect(top.length).toBeLessThan(2000);
    const { state, ms } = timed([top, second], pageRecord);
    expect(state).toBe("different-paper");
    expect(ms).toBeLessThan(BOUND_MS);
    expect(timed([`${lines(count / 2, word, each)}\n${wrapped(title)}`, second], pageRecord).state).toBe("same-paper");
  }, 30_000);

  it("keeps the reading of the first lines when a page is cut to its first 400 lines and 300 characters", () => {
    expect(timed([`${jonesTop}Abstract`, second]).state).toBe("same-paper");
    expect(timed([`${"x".repeat(5000)}\n${jonesTop}Abstract`, second]).state).toBe("different-paper");
    expect(timed([`${"Notes\n".repeat(500)}${jonesTop}`, second]).state).toBe("different-paper");
  });

  it("reads a line only up to its first 300 characters", () => {
    const line = `${jones.title}${"_".repeat(400)} tail`;
    expect(timed([`${line}\nAnna Jones\nAbstract`, second]).state).toBe("same-paper");
    expect(timed([`${jones.title}${"_".repeat(100)} tail\nAnna Jones\nAbstract`, second]).state).toBe("different-paper");
  });

  it("cuts a line at 300 characters of its decomposed form, as one character decomposes to as many as 18", () => {
    expect(timed([`${jones.title}${"\ufe19".repeat(100)} tail\nAnna Jones\nAbstract`, second]).state).toBe("same-paper");
    expect(timed([`${jones.title}${"\ufe19".repeat(60)} tail\nAnna Jones\nAbstract`, second]).state).toBe("different-paper");
  });

  it("cuts a line at a character boundary, never inside a surrogate pair or between a letter and its combining marks", () => {
    const letters = "a".repeat(299);
    expect(cutLine(`${letters}\u{1d400}b`)).toBe(letters);
    expect(cutLine(`${"a".repeat(298)}\u{1d400}b`)).toBe(`${"a".repeat(298)}\u{1d400}`);
    expect(cutLine(`${letters}e\u0301\u0302`)).toBe(letters);
    expect(cutLine(`${"a".repeat(297)}e\u0301\u0302x`)).toBe(`${"a".repeat(297)}e\u0301\u0302`);
    expect(cutLine(`${"a".repeat(290)}${"\ufdfa".repeat(2)}`)).toBe("a".repeat(290));
    expect(cutLine("a".repeat(300))).toBe("a".repeat(300));
    expect(cutLine(`${"a".repeat(300)}b`)).toBe("a".repeat(300));
  });

  // A fixed bound fails on a slower runner or Node version, so the bound is a multiple of the same pages' time in a character that decomposes to itself, measured in the same run.
  // The checks see at most 300 decomposed characters a line of both, so the times stay close, while a cut that does not count the decomposed form makes them see 18 times as much.
  it("reads two pages of lines that decompose 18-fold in less than 5 times the time of the same pages in a character that decomposes to itself", () => {
    const pages = (char: string) => {
      const page = Array.from({ length: 400 }, () => `10.1234/${char.repeat(292)}`).join("\n");
      return [page, `${jonesTop}${page}`];
    };
    const hostile = pages("\ufdfa");
    const plain = pages("\u4e00");
    expect(plain[1].normalize("NFKD")).toBe(plain[1]);
    const best = { hostile: Infinity, plain: Infinity };
    for (let run = 0; run < 3; run += 1) {
      const { state, ms } = timed(hostile);
      expect(state).toBe("same-paper");
      best.hostile = Math.min(best.hostile, ms);
      best.plain = Math.min(best.plain, timed(plain).ms);
    }
    expect(best.hostile, `${best.hostile} ms against ${best.plain} ms`).toBeLessThan(5 * best.plain);
  }, 30_000);

  it("collapses a run of white space before it cuts a line", () => {
    expect(timed([`${jones.title}\nAnna${" ".repeat(400)}Jones\nAbstract`, second]).state).toBe("same-paper");
    expect(timed([`${jones.title}\nAnna${"\t".repeat(400)}Jones\nAbstract`, second]).state).toBe("different-paper");
  });

  it("reads a page only up to its first 400 lines", () => {
    const wanted = `${jonesTop}Abstract`;
    const header = "Unrelated Study of Tides\nAnna Jones, Bob Brown\n";
    expect(timed([`${"Notes\n".repeat(450)}${header}`, wanted]).state).toBe("same-paper");
    expect(timed([`${"Notes\n".repeat(300)}${header}`, wanted]).state).toBe("different-paper");
  });

  it("stops a header scan after a fixed number of filler lines", () => {
    const other = "Unrelated study of tides in estuaries\nJane A. Smith, Peter Jones\n";
    const wanted = (gap: number) => `${jonesTop}${"Notes\n".repeat(gap)}${other}`;
    expect(timed([wanted(5), second]).state).not.toBe("same-paper");
    expect(timed([wanted(60), second]).state).toBe("same-paper");
  });
});

describe("the exact limits of the identity check", () => {
  const second = "Methods\nWe enrolled adults.";
  const state = (pages: string[]) => pdfIdentity({ pages }, jones).state;
  const header = "Unrelated Study of Tides\nAnna Jones, Bob Brown\n";

  it("reads a page's first 400 lines and not the 401st", () => {
    expect(state([`${"Notes\n".repeat(398)}${header}`, `${jonesTop}Abstract`])).toBe("different-paper");
    expect(state([`${"Notes\n".repeat(399)}${header}`, `${jonesTop}Abstract`])).toBe("same-paper");
  });

  it("scans a header block through 20 filler lines and no further", () => {
    const other = "Unrelated study of tides in estuaries\nJane A. Smith, Peter Jones\n";
    expect(state([`${jonesTop}${"Notes\n".repeat(20)}${other}`, second])).toBe("different-paper");
    expect(state([`${jonesTop}${"Notes\n".repeat(21)}${other}`, second])).toBe("same-paper");
  });

  it("reads a line's first 300 characters and not the 301st", () => {
    const line = (stop: number) => `${jones.title}${"_".repeat(stop - jones.title.length)}tail\nAnna Jones\nAbstract`;
    expect(state([line(299), second])).toBe("different-paper");
    expect(state([line(300), second])).toBe("same-paper");
  });

  it.each([["....", "different-paper"], [". . . .", "different-paper"], ["...", "same-paper"], [". . .", "same-paper"], ["\u2026\u2026", "different-paper"], ["\u2026", "same-paper"]])(
    "drops a line that ends in the dot leader %j: %s", (leader, expected) => {
      expect(state([`${jones.title} ${leader}\nAnna Jones\nAbstract`, second])).toBe(expected);
    });

  it("reads a page's first 4,000 source lines and no more, so that blank lines cost no more than text", () => {
    const other = "Unrelated study of tides in estuaries\nJane A. Smith, Peter Jones\n";
    expect(state([`${jonesTop}${"\n".repeat(3996)}${other}`, second])).toBe("different-paper");
    expect(state([`${jonesTop}${"\n".repeat(3997)}${other}`, second])).toBe("same-paper");
  });
});

describe("a long record title", () => {
  const long = (words: number) => Array.from({ length: words }, (_, index) => `topic${index}`).join(" ");
  const record = (title: string): PdfRecord => ({ title, authors: [{ family: "Jones" }], doi: null });
  const wrap = (title: string, width: number) => title.replace(new RegExp(`(.{1,${width}})(?: |$)`, "g"), "$1\n").trim();

  it.each([[150, 1100], [190, 1500]])("matches a title of %i words, over %i characters, wrapped over lines of 290 characters", (words, over) => {
    const title = long(words);
    expect(title.length).toBeGreaterThan(over);
    expect(pdfIdentity({ pages: [`${wrap(title, 290)}\nAnna Jones\nAbstract`] }, record(title)).state).toBe("same-paper");
    expect(pdfIdentity({ pages: [`${wrap(title.replace("topic3 ", "topic9 "), 290)}\nAnna Jones\nAbstract`] }, record(title)).state).toBe("different-paper");
  });

  it("refuses with the title's own reason, never an error, when the title cannot fit in the six lines that are read", () => {
    const title = long(300);
    expect(pdfIdentity({ pages: [`${wrap(title, 290)}\nAnna Jones\nAbstract`] }, record(title)).state).toBe("different-paper");
  });

  it("reads a hyphen at a line end as a split word or as a compound hyphen", () => {
    expect(pdfIdentity({ pages: ["Seizure out-\ncomes after surgery\nAnna Jones"] }, record("Seizure outcomes after surgery")).state).toBe("same-paper");
    expect(pdfIdentity({ pages: ["Seizure out-\ncomes after surgery\nAnna Jones"] }, record("Seizure out comes after surgery")).state).toBe("same-paper");
    expect(pdfIdentity({ pages: ["Seizure out-\ncomes after surgery\nAnna Jones"] }, record("Seizure outs comes after surgery")).state).toBe("different-paper");
  });
});

const SEPARATORS = [", ", "; ", " · ", " | ", " & ", " and ", " AND ", " et ", " und ", " en ", " och ", " y ", " e ", " i ", " / ", " - ", " – ", " — "];
const tides = "Another study of tides\n";

describe("a separator between two names", () => {
  it.each(SEPARATORS)("%j before the matched family name keeps the byline from naming it first", (separator) => {
    expect(pdfIdentity({ pages: [`Seizure outcomes after temporal lobe surgery in adults\nBob Brown${separator}Anna Jones\nAbstract`, "Methods\nWe enrolled adults."] }, jones).state).not.toBe("same-paper");
  });

  it.each(SEPARATORS)("%j after the matched byline marks another paper's two authors below it", (separator) => {
    const below = `${jonesTop}${tides}Bob Brown${separator}Carol White\nAbstract`;
    expect(pdfIdentity({ pages: [below, "Methods\nWe enrolled adults."] }, jones).state).not.toBe("same-paper");
  });

  it.each(SEPARATORS)("%j above the matched title marks another paper's two authors above it", (separator) => {
    expect(pdfIdentity({ pages: [`${tides}Bob Brown${separator}Carol White\n${jonesTop}Abstract`, "Methods\nWe enrolled adults."] }, jones).state).not.toBe("same-paper");
  });

  it("does not split one name on an initial or a hyphen", () => {
    expect(pdfIdentity({ pages: [`${jonesTop}Abstract\nAnna E Jones-Smith\n`, "Methods\nWe enrolled adults."] }, jones).state).toBe("same-paper");
  });
});

describe("another paper's header after the paper's own address", () => {
  const address = "Department of Neurology, University of Oxford, Oxford, United Kingdom\n";
  const second = "Methods\nWe enrolled adults.";
  const after = (title: string, byline: string) => pdfIdentity({ pages: [`${jonesTop}${address}${title}\n${byline}\nAbstract`, second] }, jones).state;

  it.each([
    ["a long title over two full names", "Unrelated study of tides in estuaries and their causes", "Jane A. Smith, Peter Jones"],
    ["a title over two full names", "Unrelated study of tides in estuaries", "Jane A. Smith, Peter Jones"],
    ["a heading over two full names", "Statement of Author Contributions", "Anna Jones, Bob Brown"],
    ["a longer heading over two full names", "Faculty of Medicine and Health Sciences", "Anna Jones, Bob Brown"],
    ["a title over two names in capitals", "Unrelated study of tides in estuaries", "JANE SMITH, PETER JONES"],
    ["a title over two names in capitals joined by AND", "Unrelated study of tides in estuaries", "JANE SMITH AND PETER JONES"],
    ["a two-word title over two full names", "Tidal Dynamics", "Jane Smith, Peter Jones"],
    ["a title over surnames and initials", "Unrelated study of tides in estuaries", "Smith J, Jones P"],
    ["a title over surname-first names", "Unrelated study of tides in estuaries", "Smith, Jane, Jones, Peter"],
    ["a title over two CJK names", "Unrelated study of tides in estuaries", "\u738b\u5c0f\u660e\u3001\u674e\u534e"],
  ])("casts doubt on %s", (_name, title, byline) => {
    expect(after(title, byline)).toBe("doubtful");
  });

  it.each([
    ["a title over one person with an initial", "Unrelated study of tides in estuaries", "Jane A. Smith"],
    ["a title over one name in capitals", "Unrelated study of tides in estuaries", "JANE SMITH"],
    ["a two-word title over two names in capitals", "Tidal Dynamics", "JANE SMITH, PETER JONES"],
    ["a two-word title over one name", "Tidal Dynamics", "Anna Jones"],
    ["a two-word title over one name in capitals", "Tidal Dynamics", "ANNA MARIE JONES"],
    ["a wrapped title that ends in one word", "Unrelated study of tides in\nestuaries", "Anna Jones, Bob Brown"],
    ["a CJK title over two names", "\u6f6e\u6c50\u957f\u671f\u7814\u7a76", "\u738b\u5c0f\u660e\u3001\u674e\u534e"],
    ["an Abstract label over one person", "Abstract", "Jane A. Smith"],
  ])("keeps %s as the same paper, because a label, a place or a masthead can take that form", (_name, title, byline) => {
    expect(after(title, byline)).toBe("same-paper");
  });

  it.each([
    ["Abstract", "Methods"],
    ["Received: 12 September 2018; Accepted: 26 October 2018", "Abstract"],
    ["Academic Editor: Jane A. Smith", "Abstract"],
    ["Abstract: We enrolled adults.", "Keywords: EEG, amplifier, noise"],
  ])("keeps the paper's own %j after its address as the same paper", (first, next) => {
    expect(after(first, next)).toBe("same-paper");
  });
});

describe("where a page stops counting", () => {
  const wanted = "Global burden of photonic\nCharles R Newton, Hector H Garcia\n";
  const second = "Methods\nWe enrolled adults.";

  it.each(["References", "REFERENCES", "Bibliography", "Literature cited"])("ignores a title and byline below the %s heading", (heading) => {
    expect(pdfIdentity({ pages: [`Photonic care: a review\nJane Smith\n${heading}\n${wanted}`, second] }, burden).state).toBe("different-paper");
    expect(pdfIdentity({ pages: [`Photonic care: a review\nJane Smith\n${wanted}`, second] }, burden).state).not.toBe("different-paper");
  });

  it.each(["Corrigendum", "Author Correction", "Publisher Correction", "Addendum", "Withdrawn", "Errata", "Corrections", "Authors' replies", "Letters to the editor"])(
    "refuses a title and byline after the notice label %s on an earlier page", (label) => {
      expect(pdfIdentity({ pages: [`${label}\nThe editors note a change.`, wanted], }, burden).state).toBe("different-paper");
      expect(pdfIdentity({ pages: ["The editors note a change.", wanted] }, burden).state).toBe("same-paper");
    });

  it.each(["Corrigendum", "Author Correction", "Withdrawn", "Errata"])("refuses a title and byline below the notice label %s on the same page", (label) => {
    expect(pdfIdentity({ pages: [`${label}\n${wanted}`, second] }, burden).state).toBe("different-paper");
  });
});

describe("a contents list with dot leaders", () => {
  it("does not read an entry and its byline as the paper", () => {
    const entry = "Global burden of photonic ........................\nCharles R Newton, Hector H Garcia ........\nStroke in Asia ........\nLi Wei ........\n";
    expect(pdfIdentity({ pages: [`Inside this issue\n${entry}`, "Methods\nWe enrolled adults."] }, burden).state).toBe("different-paper");
    const bare = "Global burden of photonic\nCharles R Newton, Hector H Garcia\n";
    expect(pdfIdentity({ pages: [`Inside this issue\n${bare}`, "Methods\nWe enrolled adults."] }, burden).state).toBe("same-paper");
  });
});
