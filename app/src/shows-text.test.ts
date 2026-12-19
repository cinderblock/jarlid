import { describe, expect, test } from "bun:test";
import { allDatesUrl, byDistance, cityText, dateText, distanceKm, distanceText, headline, leadText, sourceText, timeText, type Show } from "./shows-text";

const show = (over: Partial<Show>): Show => ({
  date: "2027-04-14",
  time: null,
  venue: "",
  city: "",
  region: "",
  latitude: null,
  longitude: null,
  url: "",
  via: "",
  ...over,
});
const tacoma = show({ city: "Tacoma", region: "WA", latitude: 47.23634, longitude: -122.426834 });
const portland = show({ date: "2027-04-18", city: "Portland", region: "OR", latitude: 45.5316, longitude: -122.6668 });
const oakland = { latitude: 37.8044, longitude: -122.2712 };

describe("distance", () => {
  test("is the great-circle distance", () => {
    expect(distanceKm(oakland, portland)!).toBeCloseTo(860, -1);
    expect(distanceKm(oakland, { ...portland, ...oakland })).toBe(0);
    // Across the date line, the short way round.
    expect(distanceKm({ latitude: 0, longitude: 179 }, show({ latitude: 0, longitude: -179 }))!).toBeCloseTo(222, 0);
  });

  test("is unknown without coordinates", () => {
    expect(distanceKm(oakland, show({}))).toBeNull();
  });

  test("uses the locale's unit", () => {
    expect(distanceText(1609.344, "en-US")).toBe("1,000\u00a0mi");
    expect(distanceText(1609.344, "en")).toBe("1,000\u00a0mi");
    expect(distanceText(12.4, "en-GB")).toBe("8\u00a0mi");
    expect(distanceText(12.4, "de-DE")).toBe("12\u00a0km");
    expect(distanceText(0.2, "en-US")).toBe("under 1\u00a0mi");
  });
});

describe("headline", () => {
  test("is the soonest until we know where here is, then the nearest", () => {
    expect(headline([tacoma, portland], null)).toBe(tacoma);
    expect(headline([tacoma, portland], oakland)).toBe(portland);
  });

  test("is the first of several nights at one venue", () => {
    const second = { ...portland, date: "2027-04-19" };
    expect(headline([portland, second], oakland)).toBe(portland);
  });

  test("still leads with something when no show has coordinates", () => {
    const lost = show({ city: "Somewhere" });
    expect(headline([lost], oakland)).toBe(lost);
    expect(headline([lost, portland], oakland)).toBe(portland);
    expect(headline([], oakland)).toBeUndefined();
  });
});

describe("order", () => {
  test("is nearest first, then soonest, with the unplaceable last", () => {
    const lost = show({ city: "Somewhere" });
    const second = { ...portland, date: "2027-04-19" };
    const shows = [lost, tacoma, portland, second];
    expect(byDistance(shows, oakland)).toEqual([portland, second, tacoma, lost]);
    expect(shows[0]).toBe(lost);
  });
});

describe("wording", () => {
  test("says nearest only when nothing nearer can be missing", () => {
    expect(leadText(true, true)).toBe("Nearest show");
    expect(leadText(false, true)).toBe("On tour");
    expect(leadText(true, false)).toBe("On tour");
  });

  test("says where the list ends", () => {
    expect(sourceText({ whole: false, jambase: false })).toContain("three");
    expect(sourceText({ whole: true, jambase: true })).toContain("six months");
    // Fewer than three: the whole tour, and nothing to explain.
    expect(sourceText({ whole: true, jambase: false })).toBe("");
  });

  const now = new Date("2026-12-18T12:00:00");

  test("gives the year only when the show is far off", () => {
    expect(dateText("2027-01-28", "en-US", now)).toBe("Thu, Jan 28");
    expect(dateText("2027-12-04", "en-US", now)).toBe("Sat, Dec 4, 2027");
  });

  test("gives the venue's clock time", () => {
    expect(timeText("19:30", "en-US").replace(/\s/g, " ")).toBe("7:30 PM");
  });

  test("leaves out a missing region", () => {
    expect(cityText(tacoma)).toBe("Tacoma, WA");
    expect(cityText(show({ city: "Lisbon" }))).toBe("Lisbon");
  });

  test("escapes the artist in the link", () => {
    expect(allDatesUrl("Simon & Garfunkel")).toBe(
      "https://www.songkick.com/search?query=Simon+%26+Garfunkel&type=artists"
    );
  });
});
