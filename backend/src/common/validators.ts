import {
  ValidatorConstraint,
  ValidatorConstraintInterface,
  registerDecorator,
  ValidationOptions,
} from 'class-validator';

/** Accepts a string or a non-empty array of strings (used by `category`). */
@ValidatorConstraint({ name: 'isStringOrStringArray', async: false })
export class IsStringOrStringArrayConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    if (typeof value === 'string') {
      return true;
    }
    return (
      Array.isArray(value) &&
      value.every((item) => typeof item === 'string' && item.trim().length > 0)
    );
  }

  defaultMessage(): string {
    return '$property must be a string or an array of strings';
  }
}

export function IsStringOrStringArray(
  options?: ValidationOptions,
): PropertyDecorator {
  return (target: object, propertyName: string | symbol) => {
    registerDecorator({
      target: target.constructor,
      propertyName: String(propertyName),
      options,
      validator: IsStringOrStringArrayConstraint,
    });
  };
}

/**
 * Characters that cannot appear in a slug / entry id file name. Control
 * characters are rejected separately by services via `hasControlChars`.
 */
export const SAFE_SEGMENT_PATTERN = /^[^<>:"|?*\\/\u007f]+$/;

/** True when the string contains an ASCII control character (U+0000–U+001F). */
export function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    if (value.charCodeAt(i) < 0x20) return true;
  }
  return false;
}

/** Convert an unknown frontmatter/JSON scalar to a display string without base-to-string ambiguity. */
export function asDisplayString(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean')
    return String(value);
  if (value instanceof Date)
    return Number.isNaN(value.getTime()) ? '' : value.toISOString();
  return '';
}
