// Raw script text is parsed as HTML before the JSON parser sees it. Preserve
// the data exactly while making it impossible for a value to terminate a tag.
export function serializeJsonLd(value: object): string {
  return JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, (c) =>
    "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"),
  );
}
