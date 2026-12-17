Feature: Pay with a passkey
  As a wallet user
  I want to register a passkey and use it to pay in a shop
  So that I can confirm payments without leaving the shop

  Scenario: User registers a passkey in the wallet and pays with it in the Boutique
    Given I am a verified and logged-in wallet user
    And my device has a platform authenticator
    And I have a source wallet address configured backed by a EUR account
    And I've deposited 100.00 EUR into my EUR account

    When I register a passkey named "E2E passkey" in the wallet
    Then I should see "E2E passkey" in my list of passkeys
    And my device should hold a passkey for the wallet

    When I check out "courage" in the Boutique
    And I pay using my passkey
    Then I should see the Boutique order confirmation without visiting my wallet
    And the Boutique order should be completed
    And I should see the Boutique payment debited from my EUR account
