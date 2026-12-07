describe('Admin — Promotions', () => {
  it('adds a rate-based promotion, sees it listed, then deletes it', () => {
    const label = `Cypress Promo ${Date.now()}`;

    cy.adminLogin();
    cy.contains('button.admin-nav-link', 'Promotions').click();

    cy.contains('button', '+ Ajouter une promotion').click();
    cy.get('#promo-label').type(label);
    cy.get('#promo-percent').clear().type('15');
    cy.contains('form button', 'Ajouter').click();

    // The label cell is an editable <input> — read the DOM value directly
    // rather than relying on jQuery :contains() text matching, which
    // proved unreliable against nested input values here.
    cy.get('.admin-table input').should(($inputs) => {
      expect($inputs.toArray().some((el) => el.value === label)).to.be.true;
    });
    cy.get('.admin-table input').then(($inputs) => {
      const match = $inputs.toArray().find((el) => el.value === label);
      cy.wrap(match).closest('tr').within(() => {
        cy.contains('button', 'Supprimer').click();
        cy.confirmDialog();
      });
    });
    cy.get('body').should(($body) => {
      const inputs = $body.find('.admin-table input').toArray();
      expect(inputs.some((el) => el.value === label)).to.be.false;
    });
  });

  it('requires a code for a code-based promotion', () => {
    cy.adminLogin();
    cy.contains('button.admin-nav-link', 'Promotions').click();

    cy.contains('button', '+ Ajouter une promotion').click();
    cy.get('#promo-label').type(`Cypress Code Promo ${Date.now()}`);
    cy.get('#promo-percent').clear().type('10');
    cy.get('#promo-requires-code').check();
    cy.contains('form button', 'Ajouter').click();

    cy.get('.toast.is-visible').should('contain', 'code');
  });

  it('creates a single-use euro bon (concours) that anyone can redeem by its code', () => {
    const code = `CY${Date.now().toString().slice(-8)}`;

    cy.adminLogin();
    cy.contains('button.admin-nav-link', 'Promotions').click();
    cy.contains('button', '+ Ajouter une promotion').click();
    cy.get('#promo-kind').select('voucher');
    cy.get('#promo-label').type('Concours Cypress');
    cy.get('#promo-amount').clear().type('30');
    cy.get('#promo-code').type(code.toLowerCase());
    cy.contains('form button', 'Ajouter').click();

    cy.get('.toast.is-visible').should('contain', code);
    cy.contains('.admin-table tr', code).within(() => {
      cy.contains('Bon en euros (usage unique)');
      cy.contains('30,00');
      cy.contains('Active');
    });

    // Public booking lookup, without any account.
    cy.request(`/api/promotions/by-code/${code.toLowerCase()}`).its('body').should('deep.include', { code, discount_cents: 3000, single_use: true });

    cy.contains('.admin-table tr', code).within(() => {
      cy.contains('button', 'Supprimer').click();
      cy.confirmDialog();
    });
    cy.contains('.admin-table tr', code).should('not.exist');
  });
});

