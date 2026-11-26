import { dollars, type Cents } from "./money.js";

/**
 * Listing import that keeps FACTS only.
 * Remarks, descriptions and photo URLs are never extracted: they are the listing
 * brokerage's copyright work. A pasted URL is parsed as a string and never fetched.
 */
export interface ImportedListing {
  mlsNumber: string | null;
  addressLine: string | null;
  municipality: string | null;
  postalCode: string | null;
  price: Cents | null;
  propertyType: string | null;
  beds: number | null;
  bedsPlus: number | null;
  baths: number | null;
  taxesAnnual: Cents | null;
  taxesYear: number | null;
  condoFeeMonthly: Cents | null;
  parkingSpaces: number | null;
  garage: boolean | null;
  sqftRange: string | null;
  lotFrontageFt: number | null;
  lotDepthFt: number | null;
  basement: string | null;
  sourceUrl: string | null;
  realtorCaId: string | null;
  /** Field names we could not find, so the UI can ask the realtor to fill them in. */
  missing: string[];
}

const EMPTY: Omit<ImportedListing, "missing"> = {
  mlsNumber: null,
  addressLine: null,
  municipality: null,
  postalCode: null,
  price: null,
  propertyType: null,
  beds: null,
  bedsPlus: null,
  baths: null,
  taxesAnnual: null,
  taxesYear: null,
  condoFeeMonthly: null,
  parkingSpaces: null,
  garage: null,
  sqftRange: null,
  lotFrontageFt: null,
  lotDepthFt: null,
  basement: null,
  sourceUrl: null,
  realtorCaId: null,
};

const REQUIRED: Array<keyof ImportedListing> = ["addressLine", "price", "beds", "baths", "propertyType"];

// TRREB/PropTx numbers: board letter + 7 or 8 digits (e.g. W1234567, C12345678).
const MLS_RE = /\b([A-Z]\d{7,8})\b/;
const POSTAL_RE = /\b([ABCEGHJ-NPRSTVXY]\d[ABCEGHJ-NPRSTV-Z])\s?(\d[ABCEGHJ-NPRSTV-Z]\d)\b/i;
const MONEY = String.raw`\$\s?([\d,]+(?:\.\d{1,2})?)`;

const TYPES = [
  "Detached",
  "Semi-Detached",
  "Att/Row/Townhouse",
  "Townhouse",
  "Condo Townhouse",
  "Condo Apartment",
  "Condo Apt",
  "Link",
  "Duplex",
  "Triplex",
  "Bungalow",
];

const money = (s: string | undefined): Cents | null => (s ? dollars(Number(s.replace(/,/g, ""))) : null);
const int = (s: string | undefined): number | null => (s === undefined ? null : Number.parseInt(s, 10));

function labelled(text: string, labels: string[], value: string): RegExpMatchArray | null {
  for (const l of labels) {
    const m = text.match(new RegExp(String.raw`(?:^|\n|\s{2,}|\|)\s*${l}\s*[:#]?\s*${value}`, "i"));
    if (m) return m;
  }
  return null;
}

export function parsePastedListing(raw: string): ImportedListing {
  const text = raw.replace(/\r/g, "").replace(/\u00a0/g, " ");
  const out: ImportedListing = { ...EMPTY, missing: [] };

  const mls = labelled(text, ["MLS®?\\s*(?:Number|No\\.?|#)?", "MLS#"], MLS_RE.source) ?? text.match(MLS_RE);
  out.mlsNumber = mls?.[1]?.toUpperCase() ?? null;

  const price = labelled(text, ["List(?:ing)? Price", "Asking Price", "Price"], MONEY) ?? text.match(new RegExp(`^\\s*${MONEY}\\s*$`, "m"));
  out.price = money(price?.[1]);

  const taxes = labelled(text, ["(?:Property )?Taxes", "Annual Taxes", "Tax(?:es)? Amount"], MONEY + String.raw`(?:\s*(?:\/|for|in)?\s*(\d{4}))?`);
  out.taxesAnnual = money(taxes?.[1]);
  out.taxesYear = int(taxes?.[2]);
  if (out.taxesYear === null) out.taxesYear = int(text.match(/Tax(?:es)? Year\s*[:]?\s*(\d{4})/i)?.[1]);

  const fee = labelled(text, ["Maint(?:enance)?(?: Fees?)?", "Condo Fees?", "Monthly Fees?"], MONEY);
  out.condoFeeMonthly = money(fee?.[1]);

  const beds = labelled(text, ["Bedrooms?", "Beds?", "Bdrms?"], String.raw`(\d+)(?:\s*\+\s*(\d+))?`);
  out.beds = int(beds?.[1]);
  out.bedsPlus = int(beds?.[2]);

  const baths = labelled(text, ["Washrooms?", "Bathrooms?", "Baths?"], String.raw`(\d+(?:\.\d)?)`);
  out.baths = baths?.[1] ? Number(baths[1]) : null;

  const parking = labelled(text, ["(?:Total )?Parking(?: Spaces)?", "Park Spcs"], String.raw`(\d+)`);
  out.parkingSpaces = int(parking?.[1]);

  const garage = labelled(text, ["Garage(?: Type)?"], String.raw`([A-Za-z]+)`);
  if (garage?.[1]) out.garage = !/^(none|no)$/i.test(garage[1]);

  const sqft = labelled(text, ["(?:Approx\\.? )?Square Footage", "Sq\\.? ?Ft\\.?", "Size"], String.raw`(\d{3,5}\s*-\s*\d{3,5}|\d{3,5})`);
  out.sqftRange = sqft?.[1]?.replace(/\s/g, "") ?? null;

  const lot = text.match(/Lot(?: Size)?\s*[:]?\s*([\d.]+)\s*x\s*([\d.]+)\s*(?:ft|feet)?/i);
  if (lot) {
    out.lotFrontageFt = Number(lot[1]);
    out.lotDepthFt = Number(lot[2]);
  }

  const basement = labelled(text, ["Basement"], String.raw`([A-Za-z][A-Za-z ,/-]{1,40})`);
  out.basement = basement?.[1]?.trim() ?? null;

  const typeLine = labelled(text, ["(?:Property |Building )?Type", "Style"], String.raw`([A-Za-z/ -]{3,30})`);
  const typeCandidate = typeLine?.[1]?.trim() ?? "";
  out.propertyType =
    TYPES.find((t) => typeCandidate.toLowerCase().startsWith(t.toLowerCase())) ??
    TYPES.find((t) => new RegExp(String.raw`\b${t.replace(/[/-]/g, "\\$&")}\b`, "i").test(text)) ??
    null;

  Object.assign(out, parseAddress(text));
  // Keep only a link that looks like a listing page; media links (photos, tours) are dropped.
  const listingUrl = (text.match(/https?:\/\/\S+/g) ?? [])
    .filter((s) => !/\.(jpe?g|png|webp|gif|heic|mp4|mov)(\?|$)/i.test(s))
    .map(parseListingUrl)
    .find((u) => u.sourceUrl && (u.realtorCaId || u.mlsNumber || u.addressGuess));
  if (listingUrl) {
    out.sourceUrl = listingUrl.sourceUrl;
    out.realtorCaId = listingUrl.realtorCaId;
    out.mlsNumber ??= listingUrl.mlsNumber;
  }

  out.missing = REQUIRED.filter((k) => out[k] === null) as string[];
  return out;
}

/** Finds "123 Main St, Toronto, ON M4E 1A1" style lines. */
function parseAddress(text: string): Pick<ImportedListing, "addressLine" | "municipality" | "postalCode"> {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  for (const line of lines) {
    const m = line.match(
      /^(?:Address\s*:\s*)?(\d+[A-Z]?(?:\s*-\s*\d+)?\s+[A-Za-z0-9 .'-]+?(?:\s+(?:Unit|Suite|Apt)\s*\w+)?)\s*,\s*([A-Za-z .'-]+?)\s*,\s*(?:Ontario|ON)\b\s*(.*)$/i,
    );
    if (m) {
      const pc = m[3]?.match(POSTAL_RE);
      return {
        addressLine: m[1]!.trim(),
        municipality: m[2]!.trim(),
        postalCode: pc ? `${pc[1]} ${pc[2]}`.toUpperCase() : null,
      };
    }
  }
  return { addressLine: null, municipality: null, postalCode: null };
}

export interface ParsedUrl {
  sourceUrl: string | null;
  host: string | null;
  mlsNumber: string | null;
  realtorCaId: string | null;
  addressGuess: string | null;
}

/** Parses the URL string only. Never makes a network request. */
export function parseListingUrl(input: string): ParsedUrl {
  let u: URL;
  try {
    u = new URL(input.trim());
  } catch {
    return { sourceUrl: null, host: null, mlsNumber: null, realtorCaId: null, addressGuess: null };
  }
  if (u.protocol !== "https:" && u.protocol !== "http:")
    return { sourceUrl: null, host: null, mlsNumber: null, realtorCaId: null, addressGuess: null };

  const host = u.hostname.replace(/^www\./, "").toLowerCase();
  const path = decodeURIComponent(u.pathname);
  let realtorCaId: string | null = null;
  let slug: string | null = null;

  if (host === "realtor.ca") {
    const m = path.match(/\/real-estate\/(\d+)\/([^/]+)/);
    if (m) {
      realtorCaId = m[1]!;
      slug = m[2]!;
    }
  } else {
    // Brokerage and portal URLs usually end in an address slug, sometimes with the MLS number.
    const segs = path.split("/").filter(Boolean);
    slug = segs.reverse().find((s) => /^\d+[a-z]?-[a-z0-9-]+$/i.test(s)) ?? null;
  }

  const mls = (path + " " + u.search).toUpperCase().match(MLS_RE)?.[1] ?? null;
  return {
    sourceUrl: u.toString(),
    host,
    mlsNumber: mls,
    realtorCaId,
    addressGuess: slug ? slugToAddress(slug, mls) : null,
  };
}

function slugToAddress(slug: string, mls: string | null): string {
  let s = slug.toLowerCase();
  if (mls) s = s.replace(mls.toLowerCase(), "");
  s = s.replace(/-(on|ontario)(-[a-z]\d[a-z]\d[a-z]\d)?$/i, "");
  return s
    .split("-")
    .filter(Boolean)
    .map((w) => (/^\d/.test(w) ? w.toUpperCase() : w[0]!.toUpperCase() + w.slice(1)))
    .join(" ");
}

/** Normalised key used to stop the same house being shared twice in one story. */
export function addressKey(addressLine: string, municipality?: string | null): string {
  const abbrev: Record<string, string> = {
    street: "st",
    avenue: "ave",
    road: "rd",
    drive: "dr",
    crescent: "cres",
    court: "crt",
    boulevard: "blvd",
    place: "pl",
    circle: "cir",
    lane: "ln",
    trail: "trl",
    east: "e",
    west: "w",
    north: "n",
    south: "s",
  };
  const words = `${addressLine} ${municipality ?? ""}`
    .toLowerCase()
    .replace(/[.,#']/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => abbrev[w] ?? w);
  return words.join(" ");
}
