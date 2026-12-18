import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { photo, uploadForm } from '../test/fixtures';
import { makeSession, renderApp } from '../test/render';

describe('uploading letters on the offline stack', () => {
  it('says the AI pipeline does not run and never claims the letters will be read', async () => {
    let n = 0;
    const { user } = renderApp('/ngo/upload', {
      session: makeSession('ngo'),
      routes: { 'POST /upload-url': () => ({ data: uploadForm(++n) }) },
    });
    expect(
      await screen.findByText(/AI pipeline does not run locally. Photos you upload are stored/),
    ).toBeInTheDocument();
    await user.upload(await screen.findByLabelText(/Choose photos/), [photo('letter-a.jpg')]);
    await user.click(screen.getByRole('button', { name: 'Upload 1 photo' }));
    expect(
      await screen.findByRole('heading', { name: 'All letters uploaded' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/Nothing reads or redacts them here/)).toBeInTheDocument();
    expect(screen.queryByText('They will appear in your letters to check soon.')).toBeNull();
  });
});
