import { beforeEach, describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { useActiveSession } from './useActiveSession';
import { useAuthStore } from '../store/useAuthStore';

const Probe = () => {
  const { isPrivateRoute, enabled, authenticated } = useActiveSession();
  return (
    <span data-testid="probe">
      {`private=${isPrivateRoute} enabled=${enabled} auth=${authenticated}`}
    </span>
  );
};

const renderAt = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/c/:sessionId" element={<Probe />} />
        <Route path="/uc/:sessionId" element={<Probe />} />
      </Routes>
    </MemoryRouter>
  );

describe('useActiveSession', () => {
  beforeEach(() => {
    useAuthStore.setState({ token: null, user: null, status: 'guest' });
  });

  it('gates the private /c/:id route for guests without fetching', () => {
    renderAt('/c/abc');
    expect(screen.getByTestId('probe')).toHaveTextContent(
      'private=true enabled=false auth=false'
    );
  });

  it('allows the guest /uc/:id route for guests', () => {
    renderAt('/uc/abc');
    expect(screen.getByTestId('probe')).toHaveTextContent(
      'private=false enabled=true auth=false'
    );
  });

  it('enables the private route once authenticated', () => {
    useAuthStore.setState({ token: 'token', status: 'authenticated' });
    renderAt('/c/abc');
    expect(screen.getByTestId('probe')).toHaveTextContent(
      'private=false enabled=true auth=true'
    );
  });
});
