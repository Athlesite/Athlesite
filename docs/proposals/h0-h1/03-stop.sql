-- Emergency stop, and test H0-12. The publisher's tokens stop working at once, however
-- long they have left. Athletes' own sessions are not affected.
revoke h0_publisher from authenticator;
-- Only to continue testing after H0-12:
-- grant h0_publisher to authenticator with inherit false, set true;
