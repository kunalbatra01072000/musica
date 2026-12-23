import { userMessage } from '../lib/errors';

describe('userMessage', () => {
  it('hides native function names, keeping a readable cause', () => {
    const native = new Error(
      "Call to function 'ExpoSharing.shareAsync' has been rejected.\n→ Caused by: You don't have access to the provided file",
    );
    expect(userMessage(native, 'Couldn’t share')).toBe("You don't have access to the provided file");
    const cryptic = new Error(
      "Calling the 'shareAsync' function has failed\n→ Caused by: NSInternalInconsistencyException",
    );
    expect(userMessage(cryptic, 'Couldn’t share')).toBe('Couldn’t share');
  });

  it('keeps messages written for people and falls back for empty ones', () => {
    expect(userMessage(new Error('Pick at least two songs'), 'x')).toBe('Pick at least two songs');
    expect(userMessage(new Error('Error: Nothing to share yet'), 'x')).toBe('Nothing to share yet');
    expect(userMessage(undefined, 'Something went wrong')).toBe('Something went wrong');
  });
});
