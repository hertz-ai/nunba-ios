jest.mock('axios', () => ({create: () => ({post: jest.fn()})}));
test.each([["retained-token", null, false], ["retained-token", "", false], ["", "123", false], ["valid-token", "123", true]])('a complete restored session requires token and account ID', (token, id, expected) => {
 expect(require('../js/ios/services/signupApi').isCompleteSession(token, id)).toBe(expected);
});
