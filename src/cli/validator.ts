import { CliError } from '../runtime/output.js';
import { commandSpec, virtualMultipartFileField, type CommandSpec, type Field } from './manifest.js';

export function resolvedField(field: Field, schema: CommandSpec['input_schema']): Field {
  if (!field.$ref) return field;
  const name = field.$ref.replace('#/$defs/', '');
  const resolved = schema.$defs?.[name];
  if (!resolved) throw new CliError('UNSUPPORTED_SCHEMA', 6);
  return resolved;
}

export function parameterType(field: Field, schema: CommandSpec['input_schema']): string | undefined {
  const resolved = resolvedField(field, schema);
  if (resolved.allOf?.length) return parameterType(resolved.allOf[0]!, schema);
  const union = resolved.anyOf ?? resolved.oneOf;
  if (union) {
    const nonNull = union.find(option => resolvedField(option, schema).type !== 'null');
    return nonNull ? parameterType(nonNull, schema) : undefined;
  }
  return resolved.type;
}

export function describeFieldExpectation(field: Field, schema: CommandSpec['input_schema']): string {
  const resolved = resolvedField(field, schema);
  if (resolved.allOf?.length) {
    return resolved.allOf.map(option => describeFieldExpectation(option, schema)).join(' & ');
  }
  const union = resolved.anyOf ?? resolved.oneOf;
  if (union?.length) {
    return [...new Set(union.map(option => describeFieldExpectation(option, schema)))].join(' | ');
  }
  if (Object.hasOwn(resolved, 'const')) return JSON.stringify(resolved.const);
  if (resolved.enum?.length) {
    const shown = resolved.enum.slice(0, 8).map(item => String(item)).join(' | ');
    return resolved.enum.length > 8 ? `enum: ${shown} | ...` : `enum: ${shown}`;
  }
  const base = resolved.type ?? 'any';
  const constraints: string[] = [];
  if (resolved.format) {
    const formatHints: Record<string, string> = {
      date: 'YYYY-MM-DD',
      'date-time': 'ISO date-time',
      time: 'HH:MM[:SS]',
      uuid: 'UUID',
    };
    constraints.push(formatHints[resolved.format] ?? resolved.format);
  }
  if (resolved.minimum !== undefined && resolved.maximum !== undefined) {
    constraints.push(`${resolved.minimum}..${resolved.maximum}`);
  } else {
    if (resolved.minimum !== undefined) constraints.push(`>= ${resolved.minimum}`);
    if (resolved.exclusiveMinimum !== undefined) constraints.push(`> ${resolved.exclusiveMinimum}`);
    if (resolved.maximum !== undefined) constraints.push(`<= ${resolved.maximum}`);
    if (resolved.exclusiveMaximum !== undefined) constraints.push(`< ${resolved.exclusiveMaximum}`);
  }
  if (resolved.minLength !== undefined && resolved.maxLength !== undefined) {
    constraints.push(`length ${resolved.minLength}..${resolved.maxLength}`);
  } else {
    if (resolved.minLength !== undefined) constraints.push(`minLength ${resolved.minLength}`);
    if (resolved.maxLength !== undefined) constraints.push(`maxLength ${resolved.maxLength}`);
  }
  if (resolved.minItems !== undefined) constraints.push(`minItems ${resolved.minItems}`);
  if (resolved.maxItems !== undefined) constraints.push(`maxItems ${resolved.maxItems}`);
  if (resolved.pattern) constraints.push(`pattern /${resolved.pattern}/`);
  return constraints.length ? `${base} (${constraints.join(', ')})` : base;
}

function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function matchesFormat(format: string | undefined, value: string): boolean {
  if (!format) return true;
  if (format === 'uuid') return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
  if (format === 'date') return isValidIsoDate(value);
  if (format === 'date-time') {
    if (!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?$/i.test(value)) return false;
    return isValidIsoDate(value.slice(0, 10)) && Number.isFinite(Date.parse(value));
  }
  if (format === 'time') return /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?$/i.test(value);
  return true;
}

export function matchesField(field: Field, value: unknown, schema: CommandSpec['input_schema']): boolean {
  const resolved = resolvedField(field, schema);
  if (resolved.allOf) return resolved.allOf.every(option => matchesField(option, value, schema));
  if (resolved.anyOf) return resolved.anyOf.some(option => matchesField(option, value, schema));
  if (resolved.oneOf) return resolved.oneOf.filter(option => matchesField(option, value, schema)).length === 1;
  if (resolved.enum && !resolved.enum.includes(value)) return false;
  if (Object.hasOwn(resolved, 'const') && value !== resolved.const) return false;
  if (resolved.type === undefined) return true;
  switch (resolved.type) {
    case 'null': return value === null;
    case 'boolean': return typeof value === 'boolean';
    case 'integer': return Number.isSafeInteger(value) &&
      (resolved.minimum === undefined || (value as number) >= resolved.minimum) &&
      (resolved.maximum === undefined || (value as number) <= resolved.maximum) &&
      (resolved.exclusiveMinimum === undefined || (value as number) > resolved.exclusiveMinimum) &&
      (resolved.exclusiveMaximum === undefined || (value as number) < resolved.exclusiveMaximum);
    case 'number': return typeof value === 'number' && Number.isFinite(value) &&
      (resolved.minimum === undefined || value >= resolved.minimum) &&
      (resolved.maximum === undefined || value <= resolved.maximum) &&
      (resolved.exclusiveMinimum === undefined || value > resolved.exclusiveMinimum) &&
      (resolved.exclusiveMaximum === undefined || value < resolved.exclusiveMaximum);
    case 'array': return Array.isArray(value) && (resolved.minItems === undefined || value.length >= resolved.minItems) &&
      (resolved.maxItems === undefined || value.length <= resolved.maxItems) && value.every(item => !resolved.items || matchesField(resolved.items, item, schema));
    case 'object': {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
      const object = value as Record<string, unknown>;
      const entries = Object.entries(object);
      if (resolved.minProperties !== undefined && entries.length < resolved.minProperties) return false;
      if (resolved.maxProperties !== undefined && entries.length > resolved.maxProperties) return false;
      return (resolved.required ?? []).every(key => Object.hasOwn(object, key)) && entries.every(([key, item]) => {
        if (resolved.propertyNames && !matchesField(resolved.propertyNames, key, schema)) return false;
        let matchedKnown = false;
        if (resolved.properties && Object.hasOwn(resolved.properties, key)) {
          matchedKnown = true;
          if (!matchesField(resolved.properties[key], item, schema)) return false;
        }
        if (resolved.patternProperties) {
          for (const [pattern, patternField] of Object.entries(resolved.patternProperties)) {
            if (new RegExp(pattern).test(key)) {
              matchedKnown = true;
              if (!matchesField(patternField, item, schema)) return false;
            }
          }
        }
        if (matchedKnown) return true;
        if (resolved.additionalProperties === false) return false;
        if (resolved.additionalProperties && typeof resolved.additionalProperties === 'object') {
          return matchesField(resolved.additionalProperties, item, schema);
        }
        return true;
      });
    }
    case 'string': return typeof value === 'string' && !value.includes('\0') && (resolved.maxLength === undefined || value.length <= resolved.maxLength) &&
      (resolved.minLength === undefined || value.length >= resolved.minLength) && (!resolved.pattern || new RegExp(resolved.pattern).test(value)) &&
      matchesFormat(resolved.format, value);
    default: throw new CliError('UNSUPPORTED_SCHEMA', 6);
  }
}

export function containsNullByte(value: unknown): boolean {
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const current = stack.pop();
    if (typeof current === 'string') {
      if (current.includes('\0')) return true;
    } else if (Array.isArray(current)) {
      for (const item of current) stack.push(item);
    } else if (current && typeof current === 'object') {
      for (const [key, item] of Object.entries(current as Record<string, unknown>)) {
        if (key.includes('\0')) return true;
        stack.push(item);
      }
    }
  }
  return false;
}

export function validateParams(id: string, params: unknown): asserts params is Record<string, unknown> {
  const spec = commandSpec(id);
  const schema = spec.input_schema;
  const virtualFile = virtualMultipartFileField(spec);
  if (!params || typeof params !== 'object' || Array.isArray(params)) throw new CliError('INVALID_PARAMS');
  const object = params as Record<string, unknown>;
  const requiredFields = [
    ...(schema.required ?? []),
    ...(virtualFile?.required ? [virtualFile.field] : []),
  ];
  const missing = requiredFields.filter(required => !Object.hasOwn(object, required));
  if (missing.length > 0) {
    const first = missing[0];
    const firstFlag = `--${first.replaceAll('_', '-')}`;
    if (missing.length === 1) {
      const field = schema.properties[first];
      const expected = field
        ? `: expected ${describeFieldExpectation(field, schema)}`
        : first === virtualFile?.field
          ? ': expected string (file path)'
          : '';
      throw new CliError('MISSING_PARAMETER', 2, `Required parameter ${first} (pass ${firstFlag}${expected})`);
    }
    const allFlags = missing.map(key => `--${key.replaceAll('_', '-')}`).join(', ');
    throw new CliError('MISSING_PARAMETER', 2, `Required parameter ${first} (missing flags: ${allFlags})`);
  }
  for (const [key, value] of Object.entries(object)) {
    if (key.includes('\0')) throw new CliError('INVALID_PARAMETER', 2, 'Parameters must not contain NUL bytes');
    if (virtualFile && key === virtualFile.field) {
      if (!virtualFile.required && (value === undefined || value === null)) continue;
      if (typeof value !== 'string' || value.length === 0 || value.includes('\0')) {
        const flag = `--${key.replaceAll('_', '-')}`;
        throw new CliError('INVALID_PARAMETER', 2, `Invalid parameter ${key} (${flag}): expected string (file path)`);
      }
      continue;
    }
    if (!Object.hasOwn(schema.properties, key)) {
      const allowedKeys = [
        ...Object.keys(schema.properties),
        ...(virtualFile ? [virtualFile.field] : []),
      ].slice(0, 10).join(', ');
      throw new CliError('UNKNOWN_PARAMETER', 2, `Unknown parameter ${key}${allowedKeys ? `. Allowed parameters: ${allowedKeys}` : ''}`);
    }
    if (containsNullByte(value)) throw new CliError('INVALID_PARAMETER', 2, `Parameter ${key} must not contain NUL bytes`);
    const field = schema.properties[key];
    if (!matchesField(field, value, schema)) {
      const flag = `--${key.replaceAll('_', '-')}`;
      throw new CliError('INVALID_PARAMETER', 2, `Invalid parameter ${key} (${flag}): expected ${describeFieldExpectation(field, schema)}`);
    }
  }
  if (id === 'file.upload') {
    if (object.purpose === 'REQUIREMENT_ATTACHMENT') {
      if (object.project_id != null) throw new CliError('INVALID_PARAMETER', 2, 'Omit --project-id for REQUIREMENT_ATTACHMENT');
    } else if (object.project_id == null) {
      throw new CliError('MISSING_PARAMETER', 2, 'Project files require --project-id');
    }
  }
}
