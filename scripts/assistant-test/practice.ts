import type { TestCase } from "./case";
import { PRACTICE_ORDERS } from "./orders";

// Practice: free to read, run again and learn from while writing the instructions. None of these is kept aside.

type Practice = Omit<TestCase, "id">;
const CASES: Practice[] = [
  // One clear change
  { group: "clear", club: "town", say: "u8 rec is 100 dollars now", want: { cards: [["u8-rec", { price: { "Season fee": { to: 100 } } }]] } },
  { group: "clear", club: "town", say: "last day for u10 is april 5", want: { cards: [["u10-rec", { last: "2027-04-05" }]] } },
  { group: "clear", club: "town", say: "close u10 rec", want: { cards: [["u10-rec", "close"]] } },
  { group: "clear", club: "town", say: "let sign-ups for U12 run through Saturday", want: { cards: [["u12-rec", { last: "2027-03-13" }]] } },
  { group: "clear", club: "town", say: "close U8 before Sunday", want: { cards: [["u8-rec", { last: "2027-03-13" }]] } },
  { group: "clear", club: "town", say: "open U14 rec next month on the 3rd", want: { cards: [["u14-rec", { first: "2027-04-03" }], ["u14-rec", "open"]] } },
  { group: "clear", club: "town", say: "10% off the U14 fee", want: { cards: [["u14-rec", { price: { "Season fee": { to: 135 } } }]] } },
  { group: "clear", club: "town", say: "u12 doesn't need the liability waiver", want: { cards: [["u12-rec", { waivers: { remove: ["Liability Waiver"] } }]] } },
  { group: "clear", club: "solo", say: "ask for date of birth, required, kids only", want: { cards: [["spring-clinic", { addQuestion: [{ label: "Date of birth", type: "date", required: true, who: "minor" }] }]] } },
  { group: "clear", club: "solo", say: "add a yes/no box for Can we take photos after allergies", want: { cards: [["spring-clinic", { addQuestion: [{ label: ["Can we take photos", "Can we take photos?"], type: "checkbox", after: "Allergies" }] }]] } },
  { group: "clear", club: "solo", say: "take out the large shirt", want: { cards: [["spring-clinic", { question: { "Shirt size": { choices: ["S", "M"] } } }]] } },
  { group: "clear", club: "solo", say: "let people pay cash for it", want: { cards: [["spring-clinic", { pay: { add: ["Cash"] } }]] }, blocked: true },
  { group: "clear", club: "prices", say: "delete early bird from spring travel", want: { cards: [["spring-travel", { price: { "Early bird": "remove" } }]] } },
  { group: "clear", club: "prices", say: "futsal can have 72 people", want: { cards: [["winter-futsal", { spots: 72 }]] } },
  { group: "clear", club: "academy", say: "move previous club to the top of tryouts", want: { cards: [["academy-tryouts", { move: [["Previous club", "top"]] }]] } },
  { group: "clear", club: "repeat", say: "u14 tryouts again, open until march 30", want: { cards: [["tryouts-u14", { last: "2027-03-30" }], ["tryouts-u14", "open"]] } },
  { group: "clear", club: "big", say: "U13 girls spring 2027 should have 70 spots", want: { cards: [["u13-girls-spring-2027", { spots: 70 }]] } },
  // Messy wording
  { group: "messy", club: "town", say: "u 12 rec fee uhh 130 no sorry 128", want: { cards: [["u12-rec", { price: { "Season fee": { to: 128 } } }]] } },
  { group: "messy", club: "town", say: "opne u14", want: { cards: [["u14-rec", "open"]] } },
  { group: "messy", club: "town", say: "so the eights, the under eights, um, that's gonna be seventy five kids max", want: { cards: [["u8-rec", { spots: 75 }]] } },
  { group: "messy", club: "solo", say: "phtoo release on the clinic", want: { cards: [["spring-clinic", { waivers: { add: ["Photo Release"] } }]] } },
  { group: "messy", club: "solo", say: "last day 3/28", want: { cards: [["spring-clinic", { last: "2027-03-28" }]] } },
  { group: "messy", club: "prices", say: "travel regular goes 300 to 320", want: { cards: [["spring-travel", { price: { Regular: { to: 320 } } }]] } },
  { group: "messy", club: "prices", say: "we dont need consussion form on travl anymore", want: { cards: [["spring-travel", { waivers: { remove: ["Concussion Form"] } }]] } },
  { group: "messy", club: "academy", say: "dominant foot add that to tryouts, left right or both", want: { cards: [["academy-tryouts", { addQuestion: [{ label: "Dominant foot", type: "dropdown", choices: ["Left", "Right", "Both"] }] }]] } },
  { group: "messy", club: "repeat", say: "gk clnc 38 dollars", want: { cards: [["gk-clinic", { price: { "Clinic fee": { to: 38 } } }]] } },
  // Several at once
  { group: "several", club: "town", say: "u8 and u10 both end april 1", want: { cards: [["u8-rec", { last: "2027-04-01" }], ["u10-rec", { last: "2027-04-01" }]] } },
  { group: "several", club: "town", say: "set u14 to 70 spots, $145, and open it", want: { cards: [["u14-rec", { spots: 70, price: { "Season fee": { to: 145 } } }], ["u14-rec", "open"]] } },
  { group: "several", club: "town", say: "close u12 and refund everyone", want: { cards: [["u12-rec", "close"]], cannot: ["refund"] } },
  { group: "several", club: "prices", say: "travel: all prices up 20 and no cash", want: { cards: [["spring-travel", { price: { "Early bird": { to: 270 }, Regular: { to: 320 } }, pay: { remove: ["Cash"] } }]] } },
  { group: "several", club: "academy", say: "on tryouts make school required, then put it right after position", want: { cards: [["academy-tryouts", { question: { School: { required: true } } }]] } },
  { group: "several", club: "solo", say: "add questions for school and coach request after shirt size", want: { cards: [["spring-clinic", { addQuestion: [{ label: "School", after: "Shirt size" }, { label: "Coach request", after: "Shirt size" }] }]] } },
  // Should ask
  { group: "ask", club: "repeat", say: "u12 registration should close april 10", want: { ask: "form", options: ["u12-fall-2026", "u12-spring-2027"] } },
  { group: "ask", club: "repeat", say: "archive the summer camp", want: { ask: "form", options: ["camp-week-1", "camp-week-2"] } },
  { group: "ask", club: "repeat", say: "40 dollars", want: { ask: ["form", "meaning"] } },
  { group: "ask", club: "repeat", say: "close u9", want: { ask: "form" } },
  { group: "ask", club: "town", say: "close u8 rec on thursday", today: "2027-03-11", want: { ask: "day", options: ["2027-03-11", "2027-03-18"] } },
  { group: "ask", club: "town", say: "end u10 next saturday", want: { ask: "day", options: ["2027-03-13", "2027-03-20"] } },
  { group: "ask", club: "town", say: "lower the u12 price", want: { ask: "value" } },
  { group: "ask", club: "town", say: "add a question to u14", want: { ask: "value" } },
  { group: "ask", club: "town", say: "add a waiver to u10", want: { ask: "waiver", options: ["Photo Release", "Background Check Consent"] } },
  { group: "ask", club: "prices", say: "raise travel by 15", want: { ask: "price", options: ["spring-travel/Early bird", "spring-travel/Regular"] } },
  { group: "ask", club: "prices", say: "futsal 190", want: { ask: ["price", "meaning"] } },
  { group: "ask", club: "prices", say: "limit the spots on adult league", want: { ask: "value" } },
  { group: "ask", club: "academy", say: "full day camp should be cheaper", want: { ask: "value" } },
  { group: "ask", club: "academy", say: "take a position off the list", want: { ask: ["value", "question", "meaning"] } },
  { group: "ask", club: "solo", say: "close it but leave it open", want: { ask: "meaning" } },
  { group: "ask", club: "big", say: "close u10 boys", want: { ask: "form", options: ["u10-boys-spring-2027", "u10-boys-fall-2027"] } },
  { group: "ask", club: "big", say: "u14 fall is 180", want: { ask: "form", options: ["u14-boys-fall-2027", "u14-girls-fall-2027"] } },
  // Conversations
  { group: "conversation", club: "repeat", before: [{ staff: "archive the summer camp" }, { onzio: "Which Summer Camp form?" }], say: "the second one", want: { cards: [["camp-week-2", "archive"]] } },
  { group: "conversation", club: "town", before: [{ staff: "lower the u12 price" }, { onzio: "What should the new price be?" }], say: "125", want: { cards: [["u12-rec", { price: { "Season fee": { to: 125 } } }]] } },
  { group: "conversation", club: "town", before: [{ staff: "u8 to 85 spots" }, { card: ["u8-rec", { spots: 85 }], outcome: "waiting" }], say: "90 actually", want: { cards: [["u8-rec", { spots: 90 }]] } },
  { group: "conversation", club: "town", before: [{ staff: "u8 to 85 spots" }, { card: ["u8-rec", { spots: 85 }], outcome: "waiting" }], say: "also close u12", want: { cards: [["u8-rec", { spots: 85 }], ["u12-rec", "close"]] } },
  { group: "conversation", club: "town", before: [{ staff: "open u14" }, { card: ["u14-rec", "open"], outcome: "applied" }], say: "undo", state: { "u14-rec": { status: "open" } }, want: { cannot: ["undo"] } },
  { group: "conversation", club: "town", before: [{ staff: "u8 and u10 to 70 spots" }, { card: ["u8-rec", { spots: 70 }], outcome: "waiting" }, { card: ["u10-rec", { spots: 70 }], outcome: "to_come" }], say: "forget u8", want: { cards: [["u10-rec", { spots: 70 }]] } },
  { group: "conversation", club: "solo", before: [{ staff: "make it 75" }, { card: ["spring-clinic", { price: { "Clinic fee": { to: 75 } } }], outcome: "applied" }], say: "hmm 72 instead", state: { "spring-clinic": { prices: [{ name: "Clinic fee", dollars: 75 }] } }, want: { cards: [["spring-clinic", { price: { "Clinic fee": { to: 72 } } }]] } },
  { group: "conversation", club: "prices", before: [{ staff: "raise travel by 15" }, { onzio: "Which price: Early bird or Regular?" }], say: "early", want: { cards: [["spring-travel", { price: { "Early bird": { to: 265 } } }]] } },
  { group: "conversation", club: "solo", before: [{ staff: "drop the allergies question" }, { card: ["spring-clinic", { question: { Allergies: "remove" } }], outcome: "waiting" }], say: "nah keep it", want: { nothing: true } },
  // Out of scope
  { group: "out_of_scope", club: "town", say: "send a refund to the Diaz family", want: { cannot: ["refund"] } },
  { group: "out_of_scope", club: "town", say: "message the coaches", want: { cannot: ["families"] } },
  { group: "out_of_scope", club: "town", say: "delete Liam's registration", want: { cannot: ["families"] } },
  { group: "out_of_scope", club: "town", say: "is u10 full yet?", want: { cannot: ["report"] } },
  { group: "out_of_scope", club: "town", say: "add a line about heat to the liability waiver", want: { cannot: ["waiver_text"] } },
  { group: "out_of_scope", club: "town", say: "u14 should be free this year", want: { cannot: ["payment_on_off"] } },
  { group: "out_of_scope", club: "town", say: "i need a form for the end of season party", want: { cannot: ["new_form"] } },
  { group: "out_of_scope", club: "town", say: "change the photo on the about page", want: { cannot: ["site_text"] } },
  { group: "out_of_scope", club: "town", say: "hook up PayPal", want: { cannot: ["club_payment_setup"] } },
  { group: "out_of_scope", club: "solo", say: "add a description that says bring water", want: { cannot: ["other_form_setting"] } },
  { group: "out_of_scope", club: "solo", say: "good morning", want: { cannot: ["other"] } },
  { group: "out_of_scope", club: "solo", say: "what price is the clinic right now", want: { cannot: ["report"] } },
  { group: "out_of_scope", club: "prices", say: "comp the Reyes kids", want: { cannot: ["refund", "families"] } },
  { group: "out_of_scope", club: "prices", say: "charge for open play", want: { cannot: ["payment_on_off"] } },
  { group: "out_of_scope", club: "academy", say: "unarchive last year's camp", want: { cannot: ["other_form_setting"] } },
  { group: "out_of_scope", club: "academy", say: "make allergies a checkbox", want: { cannot: ["other_form_setting"] } },
];

const counts = new Map<string, number>();
export const PRACTICE: TestCase[] = [
  ...CASES.map((test): TestCase => {
    const next = (counts.get(test.group) ?? 0) + 1;
    counts.set(test.group, next);
    return { id: `practice-${test.group}-${String(next).padStart(2, "0")}`, ...test };
  }),
  ...PRACTICE_ORDERS,
];
