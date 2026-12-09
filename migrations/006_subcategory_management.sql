-- Preserve existing category-management permissions for the separated section.
UPDATE roles
SET permissions = jsonb_set(permissions, '{subcategories}', permissions->'categories')
WHERE permissions ? 'categories' AND NOT permissions ? 'subcategories';
