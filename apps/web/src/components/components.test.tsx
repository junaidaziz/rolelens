import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { ChatEvent, CitationDto, FitReportDto } from '@rolelens/shared';
import { doc, json, renderWithClient, sse } from '@/test/render';
import { AddDocumentDialog, validateFile } from './add-document';
import { ChatPanel, suggestionsFor } from './chat-panel';
import { DocumentRail } from './document-rail';
import { DocumentViewer } from './drawers';
import { JobDetail } from './fit-views';
import { ScoreRing, VerdictChip } from './ui';

const file = (name: string, size = 10) => new File([new Uint8Array(size)], name);

describe('validateFile', () => {
  it('F-2 rejects unsupported, empty and oversized files before uploading', () => {
    expect(validateFile(file('cv.pdf'), 5)).toBeNull();
    expect(validateFile(file('CV.DOCX'), 5)).toBeNull();
    expect(validateFile(file('photo.png'), 5)).toMatch(/Unsupported file/);
    expect(validateFile(file('cv.pdf', 0), 5)).toMatch(/empty/);
    expect(validateFile(file('cv.pdf', 2 * 1024 * 1024), 1)).toMatch(/too large.*1 MB/);
  });
});

describe('AddDocumentDialog', () => {
  const meta = { max_upload_mb: 5 };

  it('F-2 shows an inline error for an unsupported file and does not upload it', async () => {
    const fetchMock = vi.fn(async (url: string) => (url.endsWith('/meta') ? json(meta) : json({})));
    vi.stubGlobal('fetch', fetchMock);
    renderWithClient(<AddDocumentDialog wid="w1" kind="resume" onClose={() => undefined} />);
    fireEvent.change(screen.getByLabelText('Choose a resume file'), {
      target: { files: [file('photo.png')] },
    });
    expect(await screen.findByRole('alert')).toHaveTextContent('Unsupported file');
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('/documents'))).toHaveLength(
      0,
    );
  });

  it('F-1 uploads a valid file and closes', async () => {
    const onClose = vi.fn();
    const fetchMock = vi.fn(async (url: string) =>
      url.endsWith('/meta') ? json(meta) : json(doc({ kind: 'resume' }), 202),
    );
    vi.stubGlobal('fetch', fetchMock);
    renderWithClient(<AddDocumentDialog wid="w1" kind="resume" onClose={onClose} />);
    fireEvent.change(screen.getByLabelText('Choose a resume file'), {
      target: { files: [file('cv.pdf')] },
    });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const upload = fetchMock.mock.calls.find(([url]) =>
      String(url).endsWith('/workspaces/w1/documents'),
    ) as unknown as [string, RequestInit];
    expect((upload[1].body as FormData).get('kind')).toBe('resume');
  });

  it('blocks pasted text that is too short, then shows the server error for a real failure', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.endsWith('/meta')
          ? json(meta)
          : json(
              {
                error: {
                  code: 'LIMIT_REACHED',
                  message: 'You can compare up to 10 job postings.',
                  retryable: false,
                  request_id: 'r',
                },
              },
              409,
            ),
      ),
    );
    const user = userEvent.setup();
    renderWithClient(<AddDocumentDialog wid="w1" kind="job" onClose={() => undefined} />);
    await user.type(screen.getByLabelText('Job posting text'), 'too short');
    await user.click(screen.getByRole('button', { name: 'Add job posting' }));
    expect(screen.getByRole('alert')).toHaveTextContent('at least 100 characters');

    fireEvent.change(screen.getByLabelText('Job posting text'), {
      target: { value: 'x'.repeat(150) },
    });
    await user.click(screen.getByRole('button', { name: 'Add job posting' }));
    expect(await screen.findByText('You can compare up to 10 job postings.')).toBeInTheDocument();
  });

  it('tells the user when the document was already added', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.endsWith('/meta') ? json(meta) : json({ ...doc(), duplicate: true }),
      ),
    );
    const onClose = vi.fn();
    renderWithClient(<AddDocumentDialog wid="w1" kind="job" onClose={onClose} />);
    fireEvent.change(screen.getByLabelText('Job posting text'), {
      target: { value: 'x'.repeat(150) },
    });
    await userEvent.click(screen.getByRole('button', { name: 'Add job posting' }));
    expect(
      await screen.findByText(/already added this job posting \(Job #1\)/),
    ).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('F-10 closes on Escape', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json(meta)),
    );
    const onClose = vi.fn();
    renderWithClient(<AddDocumentDialog wid="w1" kind="job" onClose={onClose} />);
    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalled();
  });
});

describe('DocumentRail', () => {
  const props = {
    wid: 'w1',
    reports: [],
    selectedJobId: null,
    maxJobs: 2,
    onSelectJob: vi.fn(),
    onOpenDocument: vi.fn(),
    onAdd: vi.fn(),
  };

  it('F-3 shows progress while processing and the reason plus Retry when failed', () => {
    renderWithClient(
      <DocumentRail
        {...props}
        documents={[
          doc({ id: 'r', kind: 'resume', label: 'Resume', status: 'structuring' }),
          doc({
            id: 'j1',
            status: 'failed',
            error_code: 'EMBEDDING_ERROR',
            error_message: 'Processing failed while indexing the document. Please retry.',
          }),
          doc({
            id: 'j2',
            label: 'Job #2',
            status: 'failed',
            error_code: 'NO_TEXT',
            error_message: 'This file has no selectable text.',
          }),
        ]}
      />,
    );
    expect(screen.getByRole('status', { name: /Resume: Identifying skills/ })).toBeInTheDocument();
    const alerts = screen.getAllByRole('alert');
    expect(
      within(alerts[0] as HTMLElement).getByRole('button', { name: /Retry/ }),
    ).toBeInTheDocument();
    // Retrying a scan would fail again, so no Retry is offered for it.
    expect(within(alerts[1] as HTMLElement).queryByRole('button', { name: /Retry/ })).toBeNull();
  });

  it('F-7 offers to add a resume when there is none, and disables adding jobs at the limit', () => {
    renderWithClient(
      <DocumentRail {...props} documents={[doc({ id: 'a' }), doc({ id: 'b', label: 'Job #2' })]} />,
    );
    expect(screen.getByRole('button', { name: /Add your resume/ })).toBeEnabled();
    expect(screen.getByRole('button', { name: /Add a job posting/ })).toBeDisabled();
  });

  it('shows a visible warning for a document with injected instructions', () => {
    renderWithClient(
      <DocumentRail
        {...props}
        documents={[
          doc({
            warnings: [
              {
                code: 'POSSIBLE_INJECTION',
                message: 'This document contains text that looks like instructions to an AI.',
              },
            ],
          }),
        ]}
      />,
    );
    expect(screen.getByText(/looks like instructions to an AI/)).toBeInTheDocument();
  });
});

describe('fit views', () => {
  const report: FitReportDto = {
    job_document_id: 'j1',
    label: 'Job #1',
    title: 'Senior Backend Engineer',
    status: 'ready',
    score: 63,
    must_have_coverage: 67,
    model: 'm',
    updated_at: '',
    requirements: [
      {
        id: 'r1',
        text: 'Strong TypeScript',
        importance: 'must_have',
        category: 'skill',
        verdict: 'met',
        rationale: 'You list TypeScript.',
        evidence: [{ chunk_id: 'c1', document_id: 'resume', quote: 'Languages: TypeScript' }],
      },
      {
        id: 'r2',
        text: 'PCI DSS',
        importance: 'nice_to_have',
        category: 'skill',
        verdict: 'missing',
        rationale: 'Not shown.',
        evidence: [],
      },
    ],
  };
  const props = {
    wid: 'w1',
    hasResume: true,
    onBack: vi.fn(),
    onOpenEvidence: vi.fn(),
    onAsk: vi.fn(),
  };

  it('F-8 shows verdicts as words, groups by importance, and opens the evidence in context', async () => {
    renderWithClient(<JobDetail {...props} report={report} />);
    expect(
      screen.getByRole('img', { name: 'Fit score 63 out of 100, partial match' }),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole('region', { name: 'Must-haves' })).getByText('Met'),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole('region', { name: 'Nice-to-haves' })).getByText('Missing'),
    ).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /Strong TypeScript/ }));
    await userEvent.click(screen.getByRole('button', { name: /Languages: TypeScript/ }));
    expect(props.onOpenEvidence).toHaveBeenCalledWith('resume', 'c1');

    await userEvent.click(screen.getByRole('button', { name: /PCI DSS/ }));
    expect(screen.getByText(/Nothing in your resume was found/)).toBeInTheDocument();
    await userEvent.click(
      screen.getAllByRole('button', { name: /Ask about this/ })[1] as HTMLElement,
    );
    expect(props.onAsk).toHaveBeenCalledWith('How can I close the gap on "PCI DSS" for Job #1?');
  });

  it('F-7 explains each state: no resume, still comparing, failed, nothing to score', () => {
    const { rerender } = renderWithClient(
      <JobDetail {...props} hasResume={false} report={undefined} />,
    );
    expect(screen.getByText('Add your resume to see how you fit')).toBeInTheDocument();
    const wrap = (r: FitReportDto | undefined) => <JobDetail {...props} report={r} />;
    rerender(wrap({ ...report, status: 'pending' }));
    expect(screen.getByRole('status')).toHaveTextContent('Comparing this posting');
    rerender(wrap({ ...report, status: 'failed', score: null, requirements: [] }));
    expect(screen.getByRole('alert')).toHaveTextContent('could not be completed');
    rerender(wrap({ ...report, score: null, requirements: [] }));
    expect(screen.getByText('No clear requirements in this posting')).toBeInTheDocument();
  });

  it('never relies on colour alone for a verdict or a missing score', () => {
    render(
      <>
        <VerdictChip verdict="partial" />
        <ScoreRing score={null} />
      </>,
    );
    expect(screen.getByText('Partial')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'No score available' })).toBeInTheDocument();
  });
});

describe('ChatPanel', () => {
  const citation: CitationDto = {
    index: 1,
    chunk_id: 'c1',
    document_id: 'd1',
    label: 'Resume',
    section: 'skills',
    quote: 'TypeScript',
    doc_start: 10,
    doc_end: 20,
  };
  const done: ChatEvent = {
    type: 'done',
    message_id: 'm1',
    user_message_id: 'u1',
    status: 'complete',
  };
  const props = {
    wid: 'w1',
    cid: 'c1',
    documents: [doc()],
    selectedJob: null,
    maxChars: 50,
    queued: null,
    onOpenCitation: vi.fn(),
    onOpenTrace: vi.fn(),
  };

  /** Serve an empty history, then the given response for the question. */
  const serve = (answer: () => Response) => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) =>
      init?.method === 'POST' ? answer() : json({ id: 'c1', messages: [] }),
    );
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  };
  const askQuestion = async (text = 'What am I missing?') => {
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Your question'), `${text}{Enter}`);
  };

  it('F-4/F-5 renders the streamed answer, and a citation chip opens its source', async () => {
    serve(() =>
      sse([
        { type: 'status', stage: 'generating' },
        { type: 'delta', text: 'You know **TypeScript**' },
        { type: 'citation', citation },
        { type: 'delta', text: ' [1]' },
        done,
      ]),
    );
    renderWithClient(<ChatPanel {...props} />);
    await askQuestion();
    expect(await screen.findByText('TypeScript', { selector: 'strong' })).toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: /Source 1: Resume, skills/ }));
    expect(props.onOpenCitation).toHaveBeenCalledWith(citation);
    await userEvent.click(screen.getByRole('button', { name: /How was this answered/ }));
    expect(props.onOpenTrace).toHaveBeenCalledWith('m1');
  });

  it('a rating that fails to save goes back to the saved one and says so', async () => {
    let failFeedback = false;
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/feedback')) {
        return failFeedback
          ? json({ error: { code: 'INTERNAL', message: 'Something went wrong.' } }, 500)
          : new Response(null, { status: 204 });
      }
      return init?.method === 'POST'
        ? sse([{ type: 'delta', text: 'An answer.' }, done])
        : json({ id: 'c1', messages: [] });
    });
    vi.stubGlobal('fetch', fetchMock);
    renderWithClient(<ChatPanel {...props} />);
    await askQuestion();
    const up = await screen.findByRole('button', { name: 'Good answer' });
    const down = screen.getByRole('button', { name: 'Bad answer' });

    await userEvent.click(up);
    await waitFor(() => expect(up).toHaveAttribute('aria-pressed', 'true'));

    failFeedback = true;
    await userEvent.click(down);
    expect(await screen.findByRole('alert')).toHaveTextContent('Your rating was not saved');
    // The server still holds the thumbs-up, so that is what is shown.
    expect(up).toHaveAttribute('aria-pressed', 'true');
    expect(down).toHaveAttribute('aria-pressed', 'false');

    failFeedback = false;
    await userEvent.click(down);
    await waitFor(() => expect(down).toHaveAttribute('aria-pressed', 'true'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('two quick ratings end on the second one when the first save fails late', async () => {
    const replies: ((r: Response) => void)[] = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/feedback')) {
        return new Promise<Response>((resolve) => replies.push(resolve));
      }
      return init?.method === 'POST'
        ? sse([{ type: 'delta', text: 'An answer.' }, done])
        : json({ id: 'c1', messages: [] });
    });
    vi.stubGlobal('fetch', fetchMock);
    renderWithClient(<ChatPanel {...props} />);
    await askQuestion();
    const up = await screen.findByRole('button', { name: 'Good answer' });
    const down = screen.getByRole('button', { name: 'Bad answer' });

    await userEvent.click(up);
    await userEvent.click(down);
    // The second save waits for the first, so they cannot arrive out of order.
    expect(replies).toHaveLength(1);

    replies[0]!(json({ error: { code: 'INTERNAL', message: 'Something went wrong.' } }, 500));
    await waitFor(() => expect(replies).toHaveLength(2));
    replies[1]!(new Response(null, { status: 204 }));

    await waitFor(() => expect(down).toHaveAttribute('aria-pressed', 'true'));
    expect(up).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('F-9 never renders HTML or scripts that appear in an answer', async () => {
    serve(() =>
      sse([
        {
          type: 'delta',
          text: 'Hi <img src=x onerror="window.pwned=1"> <script>window.pwned=1</script> [click](javascript:alert(1))',
        },
        done,
      ]),
    );
    const { container } = renderWithClient(<ChatPanel {...props} />);
    await askQuestion();
    await screen.findByRole('button', { name: /How was this answered/ });
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('a[href^="javascript"]')).toBeNull();
    expect((window as unknown as { pwned?: number }).pwned).toBeUndefined();
  });

  it('F-6 keeps the partial answer and offers a retry when the stream reports an error', async () => {
    const fetchMock = serve(() =>
      sse([
        { type: 'delta', text: 'You meet the' },
        {
          type: 'error',
          code: 'LLM_UNAVAILABLE',
          message: 'The AI service is temporarily unavailable. Please try again.',
          retryable: true,
        },
        { ...done, status: 'error' },
      ]),
    );
    renderWithClient(<ChatPanel {...props} />);
    await askQuestion();
    expect(await screen.findByRole('alert')).toHaveTextContent('temporarily unavailable');
    expect(screen.getByText('You meet the')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Try again/ }));
    await waitFor(() =>
      expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(2),
    );
    const retried = fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')[1] as [
      string,
      RequestInit,
    ];
    expect(JSON.parse(retried[1].body as string).content).toBe('What am I missing?');
  });

  it('shows the server message when the question is refused before streaming', async () => {
    serve(() =>
      json(
        {
          error: {
            code: 'RATE_LIMITED',
            message: 'Too many requests. Please slow down.',
            retryable: true,
            request_id: 'r',
          },
        },
        429,
      ),
    );
    renderWithClient(<ChatPanel {...props} />);
    await askQuestion();
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many requests');
    expect(screen.getByText('What am I missing?')).toBeInTheDocument();
  });

  it('F-10 Enter sends, Shift+Enter adds a line, and an empty or over-long question cannot be sent', async () => {
    const fetchMock = serve(() => sse([done]));
    renderWithClient(<ChatPanel {...props} />);
    const input = await screen.findByLabelText('Your question');
    const posts = () => fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST').length;
    const user = userEvent.setup();

    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    await user.type(input, '   {Enter}');
    expect(posts()).toBe(0);

    await user.clear(input);
    await user.type(input, 'line one{Shift>}{Enter}{/Shift}line two');
    expect(input).toHaveValue('line one\nline two');
    expect(posts()).toBe(0);

    await user.clear(input);
    await user.type(input, 'x'.repeat(51));
    expect(screen.getByText(/Too long by 1 character/)).toBeInTheDocument();
    await user.keyboard('{Enter}');
    expect(posts()).toBe(0);

    await user.clear(input);
    await user.type(input, 'ok{Enter}');
    await waitFor(() => expect(posts()).toBe(1));
  });

  it('F-7 explains why the input is disabled when no document is ready', async () => {
    serve(() => sse([done]));
    const { rerender } = renderWithClient(<ChatPanel {...props} documents={[]} />);
    expect(await screen.findByText(/Add a resume or a job posting to start/)).toBeInTheDocument();
    expect(screen.getByLabelText('Your question')).toBeDisabled();
    rerender(<ChatPanel {...props} documents={[doc({ status: 'embedding' })]} />);
    expect(screen.getByText(/being processed/)).toBeInTheDocument();
  });

  it('suggests questions that fit what has been uploaded', () => {
    const resume = doc({ id: 'r', kind: 'resume', label: 'Resume' });
    const job2 = doc({ id: 'j2', label: 'Job #2' });
    expect(suggestionsFor([], null)).toEqual([]);
    expect(suggestionsFor([doc()], null)[0]).toBe('What are the key requirements for Job #1?');
    expect(suggestionsFor([resume], null)[0]).toBe('Summarise my strongest skills');
    expect(suggestionsFor([resume, doc(), job2], job2)).toEqual(
      expect.arrayContaining([
        'What skills am I missing for Job #2?',
        'Which posting is the best fit for me, and why?',
      ]),
    );
    expect(suggestionsFor([resume, doc({ status: 'parsing' })], null)[0]).toBe(
      'Summarise my strongest skills',
    );
  });
});

describe('DocumentViewer', () => {
  const detail = {
    ...doc({ id: 'd1' }),
    raw_text: 'Skills: TypeScript and PostgreSQL. Education: BSc.',
    structured: null,
    chunks: [
      { id: 'c1', ordinal: 0, section: 'skills', heading: null, char_start: 8, char_end: 33 },
    ],
  };

  it('F-5 highlights the cited range, or a whole chunk when given a chunk id', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json(detail)),
    );
    const { unmount } = renderWithClient(
      <DocumentViewer
        wid="w1"
        target={{ documentId: 'd1', range: { start: 8, end: 18 } }}
        onClose={() => undefined}
      />,
    );
    await waitFor(() => expect(document.querySelector('mark')).toHaveTextContent('TypeScript'));
    unmount();
    renderWithClient(
      <DocumentViewer
        wid="w1"
        target={{ documentId: 'd1', chunkId: 'c1' }}
        onClose={() => undefined}
      />,
    );
    await waitFor(() =>
      expect(document.querySelector('mark')).toHaveTextContent('TypeScript and PostgreSQL'),
    );
  });

  it('shows the whole document with a note when the range is out of bounds', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => json(detail)),
    );
    renderWithClient(
      <DocumentViewer
        wid="w1"
        target={{ documentId: 'd1', range: { start: 900, end: 950 } }}
        onClose={() => undefined}
      />,
    );
    expect(await screen.findByText(/could not be located/)).toBeInTheDocument();
    expect(document.querySelector('mark')).toBeNull();
  });

  it('explains when the document has been removed', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json(
          {
            error: {
              code: 'DOCUMENT_NOT_FOUND',
              message: 'gone',
              retryable: false,
              request_id: 'r',
            },
          },
          404,
        ),
      ),
    );
    renderWithClient(
      <DocumentViewer wid="w1" target={{ documentId: 'd1' }} onClose={() => undefined} />,
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('may have been removed');
  });
});
