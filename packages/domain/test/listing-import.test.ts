import { describe, expect, it } from "vitest";
import { addressKey, parseListingUrl, parsePastedListing } from "../src/listing-import.js";
import { dollars } from "../src/money.js";

const CLIENT_REPORT = `
123 Maple Avenue, Toronto, ON M4E 1A1
MLS#: E12345678     List Price: $1,249,000
Type: Detached   Style: 2-Storey
Bedrooms: 3+1   Washrooms: 3
Taxes: $5,432.10 / 2025
Garage Type: Detached   Parking Spaces: 2
Approx. Square Footage: 1500-2000
Lot: 25.00 x 120.00 Feet
Basement: Finished, Sep Entrance
Client Remarks: Stunning renovated family home with chef's kitchen. Photos: https://cdn.example.com/p1.jpg
`;

const CONDO = `
55 Ocean Drive Unit 1204, Mississauga, Ontario L5B 0A1
MLS® Number W1234567
$689,900
Property Type Condo Apartment
Bedrooms 2
Bathrooms 2
Maintenance Fees $612.45 Monthly
Property Taxes $2,980 for 2025
Parking None
`;

describe("parsePastedListing", () => {
  it("extracts the facts from a TRREB client report", () => {
    const l = parsePastedListing(CLIENT_REPORT);
    expect(l).toMatchObject({
      mlsNumber: "E12345678",
      addressLine: "123 Maple Avenue",
      municipality: "Toronto",
      postalCode: "M4E 1A1",
      price: dollars(1_249_000),
      propertyType: "Detached",
      beds: 3,
      bedsPlus: 1,
      baths: 3,
      taxesAnnual: dollars(5_432.1),
      taxesYear: 2025,
      parkingSpaces: 2,
      garage: true,
      sqftRange: "1500-2000",
      lotFrontageFt: 25,
      lotDepthFt: 120,
      basement: "Finished, Sep Entrance",
      missing: [],
    });
  });

  it("never keeps remarks or photo links", () => {
    const json = JSON.stringify(parsePastedListing(CLIENT_REPORT));
    expect(json).not.toMatch(/Stunning|chef|cdn\.example\.com/);
  });

  it("extracts a condo from realtor.ca-style copied text", () => {
    const l = parsePastedListing(CONDO);
    expect(l).toMatchObject({
      mlsNumber: "W1234567",
      addressLine: "55 Ocean Drive Unit 1204",
      municipality: "Mississauga",
      postalCode: "L5B 0A1",
      price: dollars(689_900),
      propertyType: "Condo Apartment",
      beds: 2,
      baths: 2,
      condoFeeMonthly: dollars(612.45),
      taxesAnnual: dollars(2_980),
      taxesYear: 2025,
    });
  });

  it("reports which required facts it could not find", () => {
    expect(parsePastedListing("Nice house, call me").missing).toEqual([
      "addressLine",
      "price",
      "beds",
      "baths",
      "propertyType",
    ]);
  });
});

describe("parseListingUrl", () => {
  it("reads the realtor.ca id and address slug without fetching", () => {
    const u = parseListingUrl("https://www.realtor.ca/real-estate/27654321/123-maple-avenue-toronto");
    expect(u.realtorCaId).toBe("27654321");
    expect(u.addressGuess).toBe("123 Maple Avenue Toronto");
    expect(u.host).toBe("realtor.ca");
  });

  it("finds an MLS number embedded in a brokerage URL", () => {
    const u = parseListingUrl("https://brokerage.example.ca/listings/w1234567/55-ocean-drive-mississauga-on");
    expect(u.mlsNumber).toBe("W1234567");
    expect(u.addressGuess).toBe("55 Ocean Drive Mississauga");
  });

  it("rejects non-http schemes and junk", () => {
    expect(parseListingUrl("javascript:alert(1)").sourceUrl).toBeNull();
    expect(parseListingUrl("not a url").sourceUrl).toBeNull();
  });
});

describe("addressKey", () => {
  it("treats Avenue/Ave and punctuation as the same address", () => {
    expect(addressKey("123 Maple Avenue", "Toronto")).toBe(addressKey("123 maple ave.", "TORONTO"));
  });
});
