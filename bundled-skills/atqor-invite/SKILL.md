---
name: atqor-invite
description: Turn event notes or finished copy into a branded atQor employee invitation with event-specific artwork, an editable email draft, and an HTML preview. Use for internal celebrations, workshops, team events, and other invitations to atQorians.
---

# atQor Invite

Turn the supplied content into a complete email draft using the atQor invitation layout. Preserve the user's language, event facts, links, and any wording they want verbatim. For rough notes, write a warm greeting, a short invitation, the relevant logistics, and a friendly closing. Use the supplied event name, date, or hashtag in the subject when useful. Leave out any logistics or sender details the user hasn't provided. Mention consequential omissions or contradictions in chat.

## Event artwork

Use supplied finished artwork if the user provides it. Otherwise, load the sibling [image-generation skill](../image-generation/SKILL.md). If the sibling is unavailable, find the installed skill by its exact name `image-generation`. Follow its atQor image generation workflow for one square PNG. Create a single clear focal point based on the event and leave space around it so it reads well at the 232 × 247 px display size. Keep the logistics, RSVP link, and atQor branding in the email itself. Include image text only when the user requests it.

For the embedded draft, save the generated PNG from the exact returned Blob URL using available authorized access. Check the image when a viewer is available. If generation or access is blocked, build the draft without event artwork and tell the user what blocked the image. Follow the image skill's retry and provider guidance.

## Build the invitation

Write UTF-8 JSON using the fields below. Only `subject` is required. `greeting` defaults to `Dear atQorians,` and `signature` appears below the footer when supplied. `details` is an ordered array of label/value pairs. Put supplementary links in the text or details. The builder supports `**bold**`, HTTP(S) URLs, and `[label](https://...)` links.

```json
{
  "subject": "Join us for the atQor book swap",
  "intro": "Have a favourite read to share?",
  "body": "Bring **one book** and pick a new one to take home.",
  "details": [["Venue", "Library"]],
  "closing": "See you among the shelves!",
  "alt": "A stack of colourful books"
}
```

Run the builder with Python 3 from the output workspace. Use a fresh output stem. For an illustrated draft, install Pillow from `scripts/requirements.txt` if it is missing.

```powershell
python "<skill directory>/scripts/build.py" notes.json invite --artwork artwork.png
```

Omit `--artwork` when building a draft without the event image. The builder includes the original reusable atQor header and footer. Check the preview against the supplied facts and verify the images display. Return the subject and links to the editable `.eml` draft and self-contained `.html` preview. If the image skill generated new artwork, also display its exact Blob URL as a Markdown image. Leave the sender and recipients blank. Provide the draft in chat for the user to review and send.
