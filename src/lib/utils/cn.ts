import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// Teach tailwind-merge about our custom type scale so `text-label-md` and `text-primary`
// are treated as different groups (size vs colour) and don't override each other.
const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      "font-size": [
        {
          text: [
            "display-xl",
            "display-lg",
            "display-sm",
            "headline-lg",
            "headline-md",
            "title-lg",
            "title-md",
            "body-lg",
            "body-md",
            "label-lg",
            "label-md",
            "label-sm",
            "price-lg",
            "price-md",
          ],
        },
      ],
      shadow: [{ shadow: ["card", "raised", "sheet", "segment", "preview", "thumb", "bottom-sheet", "hero", "story", "float"] }],
    },
  },
});

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
