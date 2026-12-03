-- Defense-in-depth for wallet balances: never allow a negative balance even if
-- an application-level guard is bypassed or races.
ALTER TABLE wallet_balances
  ADD CONSTRAINT wallet_balances_balance_nonnegative CHECK (balance >= 0);