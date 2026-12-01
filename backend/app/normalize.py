"""Normalize explicit source values without guessing missing information."""

import re


BANGLA_DIGITS = str.maketrans("০১২৩৪৫৬৭৮৯", "0123456789")
PHONE_PATTERN = re.compile(r"01[3-9][0-9]{8}")


def normalize_digits(text: str) -> str:
    """Convert Bangla digits while preserving all other characters."""
    return text.translate(BANGLA_DIGITS)


def explicit_variant(message: str) -> tuple[str | None, str | None]:
    """Read an explicitly written size and adjacent color from a chat message."""
    source = normalize_digits(message)
    size_match = re.search(r"(?i)\bsize\s*[:=-]?\s*([A-Za-z0-9]{1,8})\b", source)
    color_match = re.search(r"(?i)\bcolou?r\s*[:=-]\s*([A-Za-z][A-Za-z ]{1,30})", source)
    if not color_match and size_match:
        color_match = re.match(r"\s*,\s*([A-Za-z][A-Za-z ]{1,30})(?=[.,;]|$)", source[size_match.end():])
    size = message[size_match.start(1):size_match.end(1)] if size_match else None
    color = color_match.group(1).strip() if color_match else None
    return size, color


def normalize_phone(phone: str | None) -> tuple[str | None, list[str]]:
    """Return a validated phone and warnings; only specified cleanup is allowed."""
    if phone is None:
        return None, []

    cleaned = re.sub(r"[\s-]", "", normalize_digits(phone))
    if cleaned.startswith("+880"):
        cleaned = "0" + cleaned[4:]
    elif cleaned.startswith("880"):
        cleaned = "0" + cleaned[3:]

    if PHONE_PATTERN.fullmatch(cleaned):
        return cleaned, []
    return None, ["Invalid phone: expected a Bangladeshi number matching ^01[3-9]\\d{8}$."]
