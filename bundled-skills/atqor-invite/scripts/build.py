import argparse
import base64
import io
import json
import re
from email.message import EmailMessage
from email.policy import SMTP
from email.utils import make_msgid
from html import escape
from pathlib import Path


ASSETS = Path(__file__).resolve().parents[1] / "assets"
TEXT_STYLE = "font:12pt Aptos,Calibri,Arial,sans-serif;color:#000"
INLINE_MARKUP = re.compile(
    r"\*\*(?P<bold>[^*\r\n]+)\*\*"
    r"|\[(?P<label>[^\]\r\n]+)\]\((?P<link>https?://[^\s)]+)\)"
    r"""|(?P<url>https?://[^\s<>"']+)""",
    re.IGNORECASE,
)


def html_text(text):
    parts = []
    position = 0
    for match in INLINE_MARKUP.finditer(text):
        parts.append(escape(text[position : match.start()]))
        if match["bold"] is not None:
            parts.append(f"<strong>{escape(match['bold'])}</strong>")
        elif match["link"] is not None:
            parts.append(f'<a href="{escape(match["link"])}">{escape(match["label"])}</a>')
        else:
            url = escape(match["url"])
            parts.append(f'<a href="{url}">{url}</a>')
        position = match.end()
    parts.append(escape(text[position:]))
    return "".join(parts).replace("\n", "<br>")


def plain_text(text):
    def replace_markup(match):
        if match["bold"] is not None:
            return match["bold"]
        if match["link"] is not None:
            return f"{match['label']} ({match['link']})"
        return match["url"]

    return INLINE_MARKUP.sub(replace_markup, text)


def artwork_png(path):
    from PIL import Image, ImageOps

    with Image.open(path) as source:
        image = ImageOps.exif_transpose(source).convert("RGBA")
        image = ImageOps.pad(image, (500, 532), color="white")
        canvas = Image.new("RGB", image.size, "white")
        canvas.paste(image, mask=image.getchannel("A"))
    output = io.BytesIO()
    canvas.save(output, "PNG")
    return output.getvalue()


def render_html(data, image_urls):
    content = [f"<p><strong>{html_text(data['greeting'])}</strong></p>"]
    if data["intro"]:
        content.append(f"<p>{html_text(data['intro'])}</p>")
    if "event" in image_urls:
        content.append(
            '<img align="right" hspace="12" width="232" height="247"'
            ' style="float:right;max-width:40%;height:auto"'
            f' src="{image_urls["event"]}" alt="{escape(data["alt"])}">'
        )
    if data["body"]:
        content.append(f"<p>{html_text(data['body'])}</p>")
    if data["details"]:
        rows = "<br>".join(
            f"<strong>{escape(label)}:</strong> {html_text(value)}"
            for label, value in data["details"]
        )
        content.append(f"<p>{rows}</p>")
    if data["closing"]:
        content.append(f"<p>{html_text(data['closing'])}</p>")
    signature = (
        f'<p style="{TEXT_STYLE}">{html_text(data["signature"])}</p>'
        if data["signature"] else ""
    )
    return f"""<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>{escape(data["subject"])}</title></head><body bgcolor="#ffffff">
<table align="center" role="presentation" width="746" cellpadding="0" cellspacing="0"
 style="width:100%;max-width:746px;{TEXT_STYLE}">
<tr><td><img src="{image_urls["header"]}" width="738" height="178"
 style="width:99%;height:auto;display:block" alt="atQor Invitation"></td></tr>
<tr><td style="{TEXT_STYLE}">
{"".join(content)}
<br clear="all">
</td></tr>
<tr><td><img src="{image_urls["footer"]}" width="745" height="51"
 style="width:100%;height:auto;display:block" alt="At the heart of your digital journey"></td></tr>
</table>{signature}</body></html>
"""


def build_email(data, images):
    message = EmailMessage(policy=SMTP)
    message["Subject"] = data["subject"]
    message["X-Unsent"] = "1"
    details = "\n".join(f"{label}: {value}" for label, value in data["details"])
    paragraphs = [data[field] for field in ("greeting", "intro", "body")]
    paragraphs.extend([details, data["closing"], data["signature"]])
    message.set_content("\n\n".join(plain_text(text) for text in paragraphs if text))

    content_ids = {key: make_msgid(domain="invite.local") for key in images}
    inline_urls = {key: f"cid:{value[1:-1]}" for key, value in content_ids.items()}
    message.add_alternative(render_html(data, inline_urls), subtype="html")
    html_part = message.get_body(preferencelist=("html",))
    for key, image in images.items():
        html_part.add_related(
            image, maintype="image", subtype="png", cid=content_ids[key],
            disposition="inline", filename=f"{key}.png",
        )
    return message


def read_notes(path):
    data = json.loads(path.read_text(encoding="utf-8-sig"))
    if not isinstance(data, dict):
        raise ValueError("Notes must be a JSON object.")
    defaults = {
        "subject": "",
        "greeting": "Dear atQorians,",
        "intro": "",
        "body": "",
        "closing": "",
        "signature": "",
        "alt": "Event artwork",
    }
    for field, default in defaults.items():
        data.setdefault(field, default)
        if not isinstance(data[field], str):
            raise ValueError(f"{field} must be a string.")
    if not data["subject"].strip() or re.search(r"[\r\n]", data["subject"]):
        raise ValueError("Subject must be a nonempty single line.")
    details = data.setdefault("details", [])
    if not isinstance(details, list) or any(
        not isinstance(row, list) or len(row) != 2
        or not all(isinstance(value, str) for value in row)
        for row in details
    ):
        raise ValueError("Details must be an array of [label, value] string pairs.")
    return data


def main():
    parser = argparse.ArgumentParser(description="Build an editable atQor invitation draft.")
    parser.add_argument("notes", type=Path, help="Event notes JSON file")
    parser.add_argument("output", type=Path, help="Fresh output stem for .eml and .html")
    parser.add_argument("--artwork", type=Path, help="Image to embed in the event artwork slot")
    args = parser.parse_args()
    eml_path = Path(f"{args.output}.eml")
    preview_path = Path(f"{args.output}.html")
    if eml_path.exists() or preview_path.exists():
        parser.error("Choose a fresh output stem.")

    try:
        data = read_notes(args.notes)
        images = {name: (ASSETS / f"{name}.png").read_bytes() for name in ("header", "footer")}
        if args.artwork:
            images["event"] = artwork_png(args.artwork)
        email = build_email(data, images)
        preview_urls = {
            key: "data:image/png;base64," + base64.b64encode(image).decode("ascii")
            for key, image in images.items()
        }
        preview = render_html(data, preview_urls)
        with eml_path.open("xb") as result:
            result.write(email.as_bytes())
        with preview_path.open("x", encoding="utf-8") as result:
            result.write(preview)
    except ImportError:
        parser.error("Install Pillow from scripts/requirements.txt to embed artwork.")
    except (OSError, ValueError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
