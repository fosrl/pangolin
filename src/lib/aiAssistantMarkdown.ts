/**
 * Markdown elements assistant answers never render. Images would load as
 * soon as an answer shows, so text planted in data the assistant reads (a
 * resource name, a request log line) could make it send that data to any
 * server in an image URL, with no click. Answers never need images.
 */
export const ANSWER_DISALLOWED_ELEMENTS: readonly string[] = ["img"];
