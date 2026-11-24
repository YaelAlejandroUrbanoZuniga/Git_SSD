-- Drops the DocsPercent column from T_Supplier (Supplier.docsPercent, removed
-- from schema.prisma). It was written as 0 on every create and accepted on
-- PATCH, but never displayed or used in any calculation: the document
-- completion bar (getDocsBarColor) derives its percentage from field
-- completion, not from this column — see frontend/README.md and
-- ../CAMBIOS_ESQUEMA.md for the full reasoning.
--
-- In TEST the column is dropped by `npx prisma db push`; run THIS script by
-- hand on an existing production database, where db push is not used.
--
-- Idempotent: only acts if the column still exists. DocsPercent was created
-- NOT NULL DEFAULT 0 (DF_T_Supplier_DocsPercent in the prod baseline), so its
-- DEFAULT constraint must be dropped before the column — but TEST's copy was
-- created by `prisma db push`, which never names default constraints, so the
-- name is looked up dynamically from sys.default_constraints instead of being
-- hardcoded.
DECLARE @constraintName SYSNAME;

IF EXISTS (
    SELECT 1 FROM sys.columns
    WHERE object_id = OBJECT_ID(N'[dbo].[T_Supplier]') AND name = N'DocsPercent'
)
BEGIN
    SELECT @constraintName = dc.name
    FROM sys.default_constraints dc
    JOIN sys.columns c
        ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id
    WHERE dc.parent_object_id = OBJECT_ID(N'[dbo].[T_Supplier]')
      AND c.name = N'DocsPercent';

    IF @constraintName IS NOT NULL
    BEGIN
        EXEC('ALTER TABLE [T_Supplier] DROP CONSTRAINT [' + @constraintName + ']');
        PRINT 'Dropped default constraint ' + @constraintName + ' on T_Supplier.DocsPercent.';
    END

    ALTER TABLE [T_Supplier] DROP COLUMN [DocsPercent];
    PRINT 'Dropped column T_Supplier.DocsPercent.';
END
ELSE
BEGIN
    PRINT 'T_Supplier.DocsPercent does not exist — nothing to do.';
END
