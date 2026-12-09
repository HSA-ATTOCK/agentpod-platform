/**
 * Baba's "pick from versions" tool: shows 2–4 versions side by side in the chat (logos, homepage
 * designs, banners, taglines) so the user taps the one they like. It runs on our server
 * (src/lib/baba/custom-tools.ts), which finds the saved files and shows the card.
 */

export const choiceTools = [
  {
    type: "custom",
    name: "show_choices",
    description:
      "Show the user 2 to 4 versions side by side in the chat, each with a 'Use this one' button, e.g. 3 logo ideas or 3 homepage designs. " +
      "Save each version first in /mnt/session/outputs/ as its own file: a picture (png, jpg, webp, gif), an svg, or ONE self-contained html page " +
      "(CSS in a <style> tag, pictures as https links or inline svg). For words (taglines, names) give text instead of a file. " +
      "After calling it, stop and wait: the user's pick comes back as a message.",
    input_schema: {
      type: "object",
      properties: {
        question: { type: "string", description: "Shown above the versions, e.g. \"Which logo do you like best?\"" },
        options: {
          type: "array",
          minItems: 2,
          maxItems: 4,
          items: {
            type: "object",
            properties: {
              title: { type: "string", description: "A 1 to 4 word name, e.g. \"Bold and modern\"." },
              description: { type: "string", description: "One short sentence on what makes it different." },
              file: { type: "string", description: "The file's path in /mnt/session/outputs/, e.g. /mnt/session/outputs/logo-1.svg." },
              text: { type: "string", description: "For a words-only version (a tagline, a name), the words themselves." },
            },
            required: ["title"],
          },
        },
      },
      required: ["question", "options"],
    },
  },
];

export const CHOICE_RULES = `PICK FROM VERSIONS (show_choices):
- When the user asks for several ideas, options or versions of something they'll choose between (e.g. "make 3 logo ideas", "give me a few homepage designs", "some taglines"), make each version, then call show_choices so they can compare them side by side and tap one. Default to 3 versions when they don't say how many (2 to 4).
- Make the versions clearly different (style, layout, colours, tone), not small tweaks of one idea. For visual work the UI/UX Designer (or the Website Builder for pages) can make them; save each as its own file in /mnt/session/outputs/ with plain names (logo-1.svg, logo-2.svg, home-1.html...).
- Homepage versions are single self-contained html files (CSS inside, no local pictures: use inline svg or https pictures), just the homepage. Don't publish a preview for each one: publish only the one they pick, once it's built properly.
- Logos: svg (or png). Words (taglines, names, headlines): use text, no file.
- After show_choices, say one short line ("Here are 3 versions; tap the one you like") and stop. Don't describe each one again in the chat.
- When the message says "I pick option N", carry on with that version only (finish it, build the full site from it, make the other sizes of the logo...). If they ask for changes instead, make them and show new versions or carry on as asked.`;
