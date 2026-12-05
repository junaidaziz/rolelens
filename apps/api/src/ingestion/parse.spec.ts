import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FIXTURE_DIR, fixture } from '../../test/fixtures';
import { makePdf, makeScannedPdf } from '../../test/helpers';
import { detectFileType } from './file-type';
import { parseFile } from './parse';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

describe('detectFileType', () => {
  it('U-G1 recognises real PDF and DOCX files by their bytes', async () => {
    expect(detectFileType(await makePdf('hello'), 'cv.pdf')).toBe('pdf');
    expect(detectFileType(readFileSync(join(FIXTURE_DIR, 'resume-backend.docx')), 'cv.docx')).toBe(
      'docx',
    );
  });

  it('U-G1 ignores the extension: a PDF named .txt is still a PDF', async () => {
    expect(detectFileType(await makePdf('hello'), 'cv.txt')).toBe('pdf');
  });

  it('U-G1 rejects a PNG renamed to .pdf, executables and other zips', () => {
    expect(detectFileType(PNG, 'cv.pdf')).toBeNull();
    expect(detectFileType(Buffer.from('MZ\u0090\u0000binary'), 'setup.exe')).toBeNull();
    expect(
      detectFileType(Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]), 'archive.docx'),
    ).toBeNull();
  });

  it('accepts UTF-8 text only with a text extension', () => {
    expect(detectFileType(Buffer.from('plain résumé text'), 'cv.txt')).toBe('text');
    expect(detectFileType(Buffer.from('# Job'), 'job.md')).toBe('text');
    expect(detectFileType(Buffer.from('plain text'), 'cv.html')).toBeNull();
    expect(detectFileType(Buffer.from([0x68, 0x00, 0x69]), 'cv.txt')).toBeNull();
    expect(detectFileType(Buffer.from([0xff, 0xfe, 0xfd]), 'cv.txt')).toBeNull();
  });

  it('rejects an empty file', () => {
    expect(detectFileType(Buffer.alloc(0), 'cv.pdf')).toBeNull();
  });
});

describe('parseFile', () => {
  it('I-2 extracts text from a real PDF', async () => {
    const text = await parseFile(await makePdf(fixture('resume-backend.txt')), 'pdf');
    expect(text).toContain('Northwind Pay');
    expect(text).toContain('AWS Certified Solutions Architect');
  });

  it('I-2 extracts text from a real DOCX', async () => {
    const text = await parseFile(readFileSync(join(FIXTURE_DIR, 'resume-backend.docx')), 'docx');
    expect(text).toContain('Northwind Pay');
  });

  it('I-3 reports NO_TEXT for a scanned PDF with no text layer', async () => {
    await expect(parseFile(await makeScannedPdf(), 'pdf')).rejects.toMatchObject({
      code: 'NO_TEXT',
    });
  });

  it('I-4 reports ENCRYPTED for a password-protected PDF', async () => {
    const pdf = async () => {
      throw Object.assign(new Error('No password given'), { name: 'PasswordException' });
    };
    await expect(parseFile(Buffer.from('%PDF-1.7'), 'pdf', { pdf })).rejects.toMatchObject({
      code: 'ENCRYPTED',
    });
  });

  it('reports PARSE_ERROR for a corrupt file', async () => {
    await expect(parseFile(Buffer.from('%PDF-1.7 not really a pdf'), 'pdf')).rejects.toMatchObject({
      code: 'PARSE_ERROR',
    });
    await expect(
      parseFile(Buffer.from('PK\u0003\u0004 word/ broken'), 'docx'),
    ).rejects.toMatchObject({ code: 'PARSE_ERROR' });
  });

  it('returns text files as they are', async () => {
    expect(await parseFile(Buffer.from('hello'), 'text')).toBe('hello');
  });
});
