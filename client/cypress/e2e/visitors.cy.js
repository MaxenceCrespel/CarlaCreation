describe('Admin — Visiteurs', () => {
  it('a few public page visits show up in the admin stats', () => {
    // Generate some deterministic traffic — other specs in the suite also
    // navigate public pages, so this test doesn't assume it's the only
    // source of traffic, just that it's never zero by the time it runs.
    cy.visit('/');
    cy.visit('/services');
    cy.visit('/contact');

    cy.adminLogin();
    cy.contains('button.admin-nav-link', 'Visiteurs').click();

    cy.get('.kpi-card').should('have.length', 4);
    cy.contains('.kpi-card', 'Visiteurs uniques').find('.kpi-value').invoke('text').then((text) => {
      expect(Number(text)).to.be.greaterThan(0);
    });
    cy.contains('.kpi-card', 'Pages vues').find('.kpi-value').invoke('text').then((text) => {
      expect(Number(text)).to.be.greaterThan(0);
    });

    cy.contains('.rank-list .rank-row', 'Accueil').should('exist');
  });

  it('a tagged link (?source=…) is counted under "Provenance" and removed from the address', () => {
    cy.intercept('POST', '/api/track').as('track');
    cy.visit('/services?source=Insta');
    cy.location('search').should('eq', '');
    cy.location('pathname').should('eq', '/services');
    cy.wait('@track').its('request.body').should('deep.include', { path: '/services', source: 'instagram' });

    cy.adminLogin();
    cy.contains('button.admin-nav-link', 'Visiteurs').click();
    cy.contains('.section-label', 'Provenance');
    cy.contains('.campaign-table tr', 'Instagram (lien)').should('exist');
  });

  it('switching period reloads the stats under a new label', () => {
    cy.adminLogin();
    cy.contains('button.admin-nav-link', 'Visiteurs').click();

    cy.get('.period-select').should('contain', '30 derniers jours').click();
    cy.contains('.period-menu button', '7 derniers jours').click();
    cy.get('.period-select').should('contain', '7 derniers jours');
    cy.get('.kpi-card').should('have.length', 4);
  });

  it('an info button explains what the metric means', () => {
    cy.adminLogin();
    cy.contains('button.admin-nav-link', 'Visiteurs').click();

    cy.contains('.kpi-card', 'Taux de rebond').find('.card-info-btn').click();
    cy.get('.explain-card').should('be.visible').and('contain', 'Taux de rebond');
    cy.get('.explain-close').click();
    cy.get('.explain-card').should('not.exist');
  });

  it('clicking a chart bar narrows every figure to that day, clicking again restores the period', () => {
    cy.adminLogin();
    cy.contains('button.admin-nav-link', 'Visiteurs').click();

    cy.get('.visitor-chart-col').should('have.length', 30);
    cy.intercept('GET', '/api/admin/visitors?period=m1&from=*').as('day');
    cy.get('.visitor-chart-col').eq(10).click();
    cy.get('.chart-readout').should('contain', 'visite');
    cy.wait('@day').its('request.url').should('match', /from=(\d{4}-\d{2}-\d{2})&to=\1$/);
    cy.get('.kpi-card').should('have.length', 4);
    cy.contains('.section-label', "Vue d'ensemble").should('not.exist');
    cy.get('.visitor-chart-col').eq(10).click();
    cy.contains('.section-label', "Vue d'ensemble");
    cy.contains('button', 'Toute la période').should('not.exist');
  });
});
