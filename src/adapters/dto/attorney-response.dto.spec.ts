import { parseAndValidate } from '#src/common/validate-dto.js';

import { AttorneyResponseDto, attorneyResponseSchema } from './attorney-response.dto.js';

const citation = {
  file: 'src/rate-limit.ts',
  startLine: 3,
  endLine: 5,
  quote: 'if (count > 5) reset();',
};

const mitigated = {
  code: 'C1',
  status: 'MITIGATED',
  argument: 'The counter is reset, but only after the window ends.',
  citation,
  proposedSeverity: 'NIT',
};

const { proposedSeverity, ...defended } = { ...mitigated, status: 'DEFENDED' };

const validate = (response: object) =>
  parseAndValidate(AttorneyResponseDto, { responses: [response] });

describe('attorney response', () => {
  it('a complete MITIGATED response validates with its citation as a class instance', async () => {
    const result = await validate(mitigated);

    expect(result).toBeInstanceOf(AttorneyResponseDto);
    expect(result.responses[0].citation?.constructor.name).toBe('Citation');
  });

  it('the complete response has the keys of the schema item', () => {
    expect(Object.keys(mitigated).sort()).toStrictEqual(
      Object.keys(attorneyResponseSchema.properties.responses.items.properties).sort()
    );
  });

  it('DEFENDED with a citation and no proposedSeverity validates', async () => {
    expect(await validate(defended)).toBeInstanceOf(AttorneyResponseDto);
  });

  it('CONCEDED with neither citation nor proposedSeverity validates', async () => {
    const { code, argument } = mitigated;

    expect(await validate({ code, argument, status: 'CONCEDED' })).toBeInstanceOf(
      AttorneyResponseDto
    );
  });

  it('DEFENDED without a citation is refused naming citation', async () => {
    const { code, status, argument } = defended;

    await expect(validate({ code, status, argument })).rejects.toThrow('responses.0.citation');
  });

  it('MITIGATED without a citation is refused', async () => {
    const { code, status, argument } = mitigated;

    await expect(validate({ code, status, argument, proposedSeverity })).rejects.toThrow(
      'responses.0.citation'
    );
  });

  it('MITIGATED without proposedSeverity is refused', async () => {
    await expect(validate({ ...defended, status: 'MITIGATED' })).rejects.toThrow(
      'responses.0.proposedSeverity'
    );
  });

  it('MITIGATED with proposedSeverity BLOCKER is refused', async () => {
    await expect(validate({ ...mitigated, proposedSeverity: 'BLOCKER' })).rejects.toThrow(
      'responses.0.proposedSeverity'
    );
  });

  it('DEFENDED with proposedSeverity NIT is refused', async () => {
    await expect(validate({ ...defended, proposedSeverity: 'NIT' })).rejects.toThrow(
      'responses.0.proposedSeverity: only allowed with MITIGATED'
    );
  });

  it('CONCEDED with a citation that has no quote is refused', async () => {
    const { file, startLine, endLine } = citation;
    const response = { ...defended, status: 'CONCEDED', citation: { file, startLine, endLine } };

    await expect(validate(response)).rejects.toThrow('responses.0.citation.quote');
  });

  it('DEFENDED with citation null is refused', async () => {
    await expect(validate({ ...defended, citation: null })).rejects.toThrow('responses.0.citation');
  });

  it.each([
    ['argument', 'responses.0.argument', (text: string) => ({ ...mitigated, argument: text })],
    [
      'quote',
      'responses.0.citation.quote',
      (text: string) => ({ ...mitigated, citation: { ...citation, quote: text } }),
    ],
  ])('a %s is accepted at 2,000 characters and refused over it', async (_field, path, withText) => {
    await expect(validate(withText('a'.repeat(2000)))).resolves.toBeInstanceOf(AttorneyResponseDto);
    await expect(validate(withText('a'.repeat(2001)))).rejects.toThrow(path);
  });
});
