import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import type { ClassConstructor } from 'class-transformer';
import type { ValidationError } from 'class-validator';

const describe = (errors: ValidationError[], parent = ''): string[] =>
  errors.flatMap(({ property, constraints, children }) => {
    const path = parent ? `${parent}.${property}` : property;

    return [
      ...Object.values(constraints ?? {}).map((message) => `${path}: ${message}`),
      ...describe(children ?? [], path),
    ];
  });

/** Rejects unknown properties. The error lists every problem with its path. */
export const parseAndValidate = async <T extends object>(
  cls: ClassConstructor<T>,
  plain: unknown
): Promise<T> => {
  // plainToInstance maps an array to an array, and validate() then passes it.
  if (typeof plain !== 'object' || plain === null || Array.isArray(plain)) {
    throw new Error(`${cls.name}: expected an object`);
  }

  const instance = plainToInstance(cls, plain);
  const errors = await validate(instance, { whitelist: true, forbidNonWhitelisted: true });

  if (errors.length > 0) {
    throw new Error(`${cls.name}: ${describe(errors).join('; ')}`);
  }

  return instance;
};
